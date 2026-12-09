import { expect, type BrowserContext, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Settings } from '../../lib/settings/types';
import { extensionOrigin, launch } from './fixtures';
import {
  configure,
  installBridge,
  local,
  mock,
  openPage,
  openPopup,
  pages,
  test,
  text,
  translate,
} from './page-fixtures';

const presets = ['border', 'muted', 'plain'] as const;
const screenshotRoot = 'docs/screenshots/phase-3';
async function shot(page: Page, name: string, locator?: string) {
  if (process.env.UPDATE_PHASE3_SCREENSHOTS !== '1') return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const options = {
      path: resolve(screenshotRoot, `${name}-${colorScheme}.png`),
      animations: 'disabled' as const,
    };
    if (locator) await page.locator(locator).screenshot(options);
    else await page.screenshot(options);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('switches page and text profiles independently from the popup', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context);
    const failing = { ...mock, id: 'auth', name: 'Auth', model: 'mock-auth' };
    const name = 'Очень длинное название профиля '.repeat(5).trim();
    await worker.evaluate(
      async ({ failing, name }) => {
        const { settings } = (await chrome.storage.local.get('settings')) as {
          settings: Settings;
        };
        await chrome.storage.local.set({
          settings: {
            ...settings,
            pageProfileId: '',
            profiles: [{ ...settings.profiles[0], name }, failing],
          },
        });
      },
      { failing, name },
    );
    const site = await openPage(context, fixtureOrigin + '/article');
    const popup = await openPopup(context);
    await popup.setViewportSize({ width: 380, height: 600 });
    const forPage = /^(Profile for pages|Профиль для страниц)$/;
    const forText = /^(Profile for text|Профиль для текста)$/;
    const pageProfile = popup.getByRole('combobox', { name: forPage });
    const textProfile = popup.getByRole('combobox', { name: forText });
    await expect(pageProfile).toHaveValue('');
    await expect(textProfile).toHaveValue(mock.id);
    await expect(
      popup.getByRole('button', { name: text.translate }),
    ).toBeDisabled();
    await pageProfile.selectOption(mock.id);
    await textProfile.selectOption(failing.id);
    await expect(pageProfile).toHaveAttribute('title', name);
    for (const colorScheme of ['light', 'dark'] as const) {
      await popup.emulateMedia({ colorScheme });
      expect(
        await popup.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(380);
    }
    await translate(popup);
    await expect(site.locator('mnt-indicator').getByRole('status')).toHaveText(
      text.done,
    );

    const source = popup.locator('#source-text');
    const input = 'The fox jumps over the lazy dog.';
    const translateText = popup.getByRole('button', {
      name: /^(Translate|Перевести)$/,
    });
    await source.fill(input);
    await translateText.click();
    await expect(popup.getByRole('alert')).toHaveText(/key|ключ/i);
    await textProfile.selectOption(mock.id);
    await expect(source).toHaveValue(input);
    await expect(popup.getByRole('alert')).toHaveCount(0);
    await translateText.click();
    await expect(popup.locator('.result')).toHaveText(
      'ehT xof spmuj revo eht yzal god.',
    );
    await expect(pageProfile).toHaveValue(mock.id);

    await pageProfile.selectOption(failing.id);
    await expect(site.locator('mnt-t').first()).toBeVisible();
    await popup
      .getByRole('button', { name: /^(Translate again|Перевести заново)$/ })
      .click();
    await expect(
      site.locator('mnt-indicator').getByRole('alert'),
    ).toBeVisible();
    await expect(popup.locator('.result')).toHaveText(
      'ehT xof spmuj revo eht yzal god.',
    );

    await popup.reload();
    await expect(pageProfile).toHaveValue(failing.id);
    await expect(textProfile).toHaveValue(mock.id);
    const options = await context.newPage();
    await options.goto(extensionOrigin + '/options.html#providers');
    await expect(options.getByLabel(forPage)).toHaveValue(failing.id);
    await expect(options.getByLabel(forText)).toHaveValue(mock.id);
    await options.getByLabel(forPage).selectOption(mock.id);
    await expect(pageProfile).toHaveValue(mock.id);
  } finally {
    await context.close();
  }
});

for (const name of pages) {
  test(`translates and restores the ${name} fixture`, async ({
    fixtureOrigin,
  }, info) => {
    const context = await launch(
      info.outputPath('profile'),
      '.output/chrome-mv3-e2e',
    );
    try {
      const worker = await configure(context);
      const site = await openPage(context, `${fixtureOrigin}/${name}`);
      if (name === 'react') {
        const next = site.getByRole('button', { name: 'Next route' });
        await next.click();
        await expect(
          site.getByText('The next route crosses the creek.'),
        ).toBeVisible();
        await next.click();
      }
      const original = await site.content();
      const popup = await openPopup(context);
      if (name === 'article') await shot(popup, 'popup', 'main');
      await translate(popup);
      await expect(site.locator('mnt-t').first()).toBeVisible();
      const indicator = site.locator('mnt-indicator');
      await expect(indicator.getByRole('status')).toHaveText(text.done);
      if (name === 'article') {
        await shot(site, 'indicator-done');
        await worker.evaluate(async (url) => {
          const tab = (await chrome.tabs.query({})).find(
            (entry) => entry.url === url,
          );
          await chrome.scripting.executeScript({
            target: { tabId: tab!.id! },
            files: ['content-scripts/content.js'],
          });
        }, fixtureOrigin + '/article');
        await expect(indicator.locator('aside')).toBeVisible();
        const link = site.locator('mnt-t a[href="#sky-map"]');
        await expect(link).toBeVisible();
        expect(await link.getAttribute('id')).toBeNull();
        await link.click();
        await expect(site).toHaveURL(/#sky-map$/);
      }
      if (name === 'news') {
        const late = site.locator('#late');
        await expect(late.locator('mnt-t')).toHaveCount(0);
        await site.evaluate(() => window.scrollTo(0, 1050));
        expect(
          await late.evaluate(
            (element) => element.getBoundingClientRect().top > innerHeight,
          ),
        ).toBe(true);
        await expect(late.locator('mnt-t')).toHaveCount(1);
        expect(
          await late.evaluate(
            (element) => element.getBoundingClientRect().top > innerHeight,
          ),
        ).toBe(true);
      }
      if (name === 'shop')
        await expect(site.locator('p > mnt-t')).toHaveCount(2);
      if (name === 'shadow')
        await expect(site.locator('#weather-panel mnt-t')).toHaveCount(1);
      if (name === 'documentation') {
        await expect(site.locator('pre mnt-t, main > code mnt-t')).toHaveCount(
          0,
        );
        await expect(indicator.locator('aside')).toHaveCSS('position', 'fixed');
      }
      await expect
        .poll(async () =>
          worker.evaluate(async (url) => {
            const tab = (await chrome.tabs.query({})).find((tab) =>
              tab.url?.startsWith(url),
            );
            return chrome.action.getBadgeText({ tabId: tab?.id });
          }, `${fixtureOrigin}/${name}`),
        )
        .toBe('ES');
      if (name === 'article') {
        await expect(indicator.locator('aside')).toHaveCount(0, {
          timeout: 6000,
        });
        await popup.getByRole('button', { name: text.restore }).click();
      } else {
        await indicator
          .getByRole('button', { name: text.restore, exact: true })
          .click();
      }
      await expect.poll(() => site.content()).toBe(original);
      await expect(
        popup.getByRole('button', { name: text.translate, exact: true }),
      ).toBeEnabled();
    } finally {
      await context.close();
    }
  });
}

test('shows provider failure and retries from the page', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    await configure(context, { ...mock, model: 'mock-auth' });
    const site = await openPage(context, fixtureOrigin + '/article');
    const popup = await openPopup(context);
    await translate(popup);
    const indicator = site.locator('mnt-indicator');
    await expect(indicator.getByRole('alert')).toBeVisible();
    await expect(
      indicator.getByRole('button', { name: /Settings|Настройки/ }),
    ).toBeVisible();
    await shot(site, 'indicator-error');
    await configure(context);
    await indicator.getByRole('button', { name: text.retry }).click();
    await expect(indicator.getByRole('status')).toHaveText(text.progress);
    await shot(site, 'indicator-progress');
    await expect(indicator.getByRole('status')).toHaveText(text.done);
    await expect(site.locator('mnt-t')).toHaveCount(8);
  } finally {
    await context.close();
  }
});

test('hiding the indicator does not stop page translation', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    await configure(context);
    const site = await openPage(context, fixtureOrigin + '/article');
    const popup = await openPopup(context);
    await translate(popup);
    const indicator = site.locator('mnt-indicator');
    await indicator
      .getByRole('button', { name: /Hide indicator|Скрыть индикатор/ })
      .click();
    await expect(indicator.locator('aside')).toHaveCount(0);
    await expect(site.locator('mnt-t')).toHaveCount(8);
    await popup.getByRole('button', { name: text.restore }).click();
    await expect(site.locator('mnt-t')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('asks before translating a page already in the target language', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    await configure(context, mock, 'border', 'en');
    const site = await openPage(context, fixtureOrigin + '/article');
    await site.evaluate(() => {
      document.documentElement.lang = 'fr';
    });
    const popup = await openPopup(context);
    await translate(popup);
    const force = site.getByRole('button', { name: text.force });
    await expect(force).toBeVisible();
    await expect(site.locator('mnt-t')).toHaveCount(0);
    await force.click();
    await expect(site.locator('mnt-t')).toHaveCount(8);
  } finally {
    await context.close();
  }
});

test('resends unfinished work after a broken port and waits for hidden text', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context);
    await worker.evaluate(() => {
      let interrupted = false;
      chrome.runtime.onConnect.addListener((port) => {
        if (port.name !== 'page-session' || interrupted) return;
        port.onMessage.addListener((message: { type: string }) => {
          if (message.type !== 'translate' || interrupted) return;
          interrupted = true;
          port.disconnect();
        });
      });
    });
    const site = await openPage(context, fixtureOrigin + '/article');
    const hidden = site.locator('#note');
    await hidden.evaluate((element) => {
      element.style.visibility = 'hidden';
    });
    const popup = await openPopup(context);
    await translate(popup);
    await expect(site.locator('mnt-t')).toHaveCount(7);
    await expect(hidden.locator('mnt-t')).toHaveCount(0);
    await hidden.evaluate((element) => {
      element.style.visibility = '';
    });
    await expect(site.locator('mnt-t')).toHaveCount(8);
  } finally {
    await context.close();
  }
});

for (const style of presets) {
  test(`renders the ${style} preset`, async ({ fixtureOrigin }, info) => {
    const context = await launch(
      info.outputPath('profile'),
      '.output/chrome-mv3-e2e',
    );
    try {
      await configure(context, mock, style);
      for (const name of ['article', 'documentation']) {
        const site = await openPage(context, `${fixtureOrigin}/${name}`);
        const popup = await openPopup(context);
        await translate(popup);
        await expect(
          site.locator('mnt-indicator').getByRole('status'),
        ).toHaveText(text.done);
        const translation = site.locator('mnt-t').first();
        await expect(translation).toHaveCSS('margin-top', /px$/);
        await expect(translation).toHaveCSS(
          'opacity',
          style === 'muted' ? '0.75' : '1',
        );
        await expect(translation).toHaveCSS(
          'border-left-width',
          style === 'border' ? '2px' : '0px',
        );
        if (process.env.UPDATE_PHASE3_SCREENSHOTS === '1')
          await expect(site.locator('mnt-indicator aside')).toHaveCount(0, {
            timeout: 6000,
          });
        await shot(site, `${name}-${style}`);
        await popup.close();
        await site.close();
      }
    } finally {
      await context.close();
    }
  });
}

for (const real of [false, true]) {
  test(`translates the article through ${real ? 'real Codex' : 'the native bridge with fake Codex'}`, async ({
    fixtureOrigin,
  }, info) => {
    test.skip(
      real && process.env.MNT_REAL_CODEX !== '1',
      'Explicit opt-in for the real engine',
    );
    test.setTimeout(real ? 65_000 : 30_000);
    const { profile, auth } = await installBridge(info, real);
    let context: BrowserContext | undefined;
    try {
      context = await launch(profile, '.output/chrome-mv3-local-e2e');
      await configure(
        context,
        real
          ? {
              ...local,
              model: process.env.MNT_REAL_CODEX_MODEL ?? 'gpt-6.2-sol',
            }
          : local,
      );
      const site = await openPage(context, fixtureOrigin + '/article');
      const popup = await openPopup(context);
      const started = Date.now();
      await translate(popup);
      await expect(site.locator('mnt-t').first()).toBeVisible({
        timeout: 48_000,
      });
      const firstMs = Date.now() - started;
      await expect(site.locator('mnt-t')).toHaveCount(8, { timeout: 48_000 });
      const totalMs = Date.now() - started;
      const plain = await site.locator('mnt-t[data-mnt-plain]').count();
      if (real) {
        console.log(
          JSON.stringify({ valid: 8 - plain, total: 8, firstMs, totalMs }),
        );
      } else {
        await expect(site.locator('mnt-t').first()).toContainText('ES:');
      }
      await expect(site.locator('mnt-t a[href="#sky-map"]')).toBeVisible();
    } finally {
      try {
        await context?.close();
      } finally {
        if (real) await rm(auth, { recursive: true, force: true });
      }
    }
  });
}
