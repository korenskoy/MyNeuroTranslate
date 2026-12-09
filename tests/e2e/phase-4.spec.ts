import { expect, type Page, type Worker } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { launch } from './fixtures';
import {
  configure,
  installBridge,
  local,
  mock,
  openPage,
  openPopup,
  test,
  text,
  translate,
} from './page-fixtures';

const done = (site: Page) => site.locator('mnt-indicator').getByRole('status');
const replace = (popup: Page) =>
  popup.getByRole('radio', { name: /^(Replace|Замена)$/ });
const bilingual = (popup: Page) =>
  popup.getByRole('radio', { name: /^(Bilingual|Двуязычный)$/ });

for (const missingFragment of [false, true]) {
  test(`recovers inline code positions when the provider drops markers${missingFragment ? ' and then a fragment' : ''}`, async ({
    fixtureOrigin,
  }, info) => {
    const context = await launch(
      info.outputPath('profile'),
      '.output/chrome-mv3-e2e',
    );
    try {
      const worker = await configure(
        context,
        {
          ...mock,
          model: missingFragment
            ? 'mock-dropped-markers-and-fragment'
            : 'mock-dropped-markers',
        },
        'border',
        'ru',
        'replace',
      );
      const site = await openPage(context, fixtureOrigin + '/article');
      await site.setContent(
        `<!doctype html><html lang="en"><p id="sample"><a href="#15800">#15800</a> keeps values with <code>useCurrentOrPrev</code>. When the parent passes <code>isOpen</code>, the <code>activationFn</code> of <code>withGlobal</code> returns <code>false</code>.</p>`,
      );
      const paragraph = site.locator('#sample');
      const original = await paragraph.textContent();
      const codes = await paragraph.locator('code').elementHandles();
      const popup = await openPopup(context);
      await translate(popup);
      await expect(paragraph).toHaveText(
        '#15800 speek seulav htiw useCurrentOrPrev. nehW eht tnerap sessap isOpen, eht activationFn fo withGlobal snruter false.',
      );
      for (const code of codes)
        expect(await code.evaluate((node) => node.isConnected)).toBe(true);
      const requests = await worker.evaluate(() =>
        performance
          .getEntriesByName('mnt-mock-request')
          .map((entry) => (entry as PerformanceMark).detail as string),
      );
      expect(requests).toHaveLength(missingFragment ? 3 : 2);
      if (missingFragment)
        expect(requests[2]?.match(/<s id="\d+">/g)).toEqual(['<s id="5">']);
      expect(requests[1]).toContain('<original>');
      await popup.getByRole('button', { name: text.restore }).click();
      await expect(paragraph).toHaveText(original!);
    } finally {
      await context.close();
    }
  });
}

const requestTimes = (worker: Worker) =>
  worker.evaluate(() =>
    performance
      .getEntriesByName('mnt-mock-request')
      .map(({ startTime }) => startTime),
  );

async function shot(page: Page, name: string, selector?: string) {
  if (process.env.UPDATE_PHASE4_SCREENSHOTS !== '1') return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const path = resolve(
      'docs/screenshots/phase-4',
      `${name}-${colorScheme}.png`,
    );
    if (selector) await page.locator(selector).screenshot({ path });
    else await page.screenshot({ path });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

for (const name of ['article', 'documentation']) {
  test(`replaces and restores the ${name} without more requests for a mode switch`, async ({
    fixtureOrigin,
  }, info) => {
    const context = await launch(
      info.outputPath('profile'),
      '.output/chrome-mv3-e2e',
    );
    try {
      const worker = await configure(context);
      const site = await openPage(context, `${fixtureOrigin}/${name}`);
      const original = await site.content();
      const paragraph = site.locator('p').first();
      const before = await paragraph.textContent();
      const popup = await openPopup(context);
      await expect(popup.locator('.output .result')).toHaveCount(0);
      await translate(popup);
      await expect(done(site)).toHaveText(text.done);
      const requests = await requestTimes(worker);
      expect(requests.length).toBeGreaterThan(0);
      await replace(popup).check();
      await expect(site.locator('mnt-t')).toHaveCount(0);
      await expect(paragraph).not.toHaveText(before!);
      if (name === 'article') await shot(popup, 'popup', 'main');
      await shot(site, `replace-${name}`);
      await bilingual(popup).check();
      await expect(paragraph.locator('mnt-t')).toBeVisible();
      await replace(popup).check();
      await expect(site.locator('mnt-t')).toHaveCount(0);
      expect(await requestTimes(worker)).toEqual(requests);
      const persisted = await worker.evaluate(
        async () => (await chrome.storage.local.get('settings')).settings,
      );
      expect(persisted).toMatchObject({ display: { mode: 'replace' } });
      await popup.getByRole('button', { name: text.restore }).click();
      await expect.poll(() => site.content()).toBe(original);
    } finally {
      await context.close();
    }
  });
}

test('translates React state and newly appended entries across pushState', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context, mock, 'border', 'es', 'replace');
    const site = await openPage(context, fixtureOrigin + '/react');
    const errors: string[] = [];
    site.on('pageerror', (error) => errors.push(error.message));
    site.on('console', (message) => {
      if (message.type() === 'error' && /react|hydration/i.test(message.text()))
        errors.push(message.text());
    });
    const popup = await openPopup(context);
    await translate(popup);
    await expect(done(site)).toHaveText(text.done);
    await expect(
      site.getByRole('button', { name: 'txeN etuor' }),
    ).toBeVisible();
    const initial = (await requestTimes(worker)).length;
    await site.getByRole('button', { name: 'txeN etuor' }).click();
    await expect(site).toHaveURL(/\/react\/next$/);
    await expect(
      site.getByText('ehT txen etuor sessorc eht keerc.'),
    ).toBeVisible();
    for (let index = 1; index <= 4; index++) {
      await site.getByRole('button', { name: 'daoL erom' }).click();
      await expect(site.locator('#route-feed li').last()).toHaveText(
        `liarT etadpu ${index} si ydaer.`,
      );
    }
    await expect(site.locator('mnt-t')).toHaveCount(0);
    expect((await requestTimes(worker)).length).toBe(initial + 5);
    expect(errors).toEqual([]);
    await shot(site, 'spa');
    await popup.getByRole('button', { name: text.restore }).click();
    await expect(
      site.getByText('The next route crosses the creek.'),
    ).toBeVisible();
    await expect(site.locator('#route-feed li').last()).toHaveText(
      'Trail update 4 is ready.',
    );
  } finally {
    await context.close();
  }
});

test('renders and updates an open shadow root and leaves the closed root unchanged', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    await configure(context);
    const site = await openPage(context, fixtureOrigin + '/shadow');
    const popup = await openPopup(context);
    await translate(popup);
    const translated = site.locator('#weather-panel mnt-t');
    await expect(translated).toHaveText('dniW dna niar sgnidaer');
    await expect(translated).toHaveCSS('border-inline-start-width', '2px');
    await expect(site.getByText('Private readings')).toHaveCount(0);
    await site.locator('#weather-panel').evaluate((node) => {
      (node.shadowRoot!.firstChild as Text).data = 'Snow and wind readings';
    });
    await expect(translated).toHaveText('wonS dna dniw sgnidaer');
    await shot(site, 'shadow');
  } finally {
    await context.close();
  }
});

for (const [model, delay] of [
  ['mock-429', 650],
  ['mock-timeout', 1000],
] as const) {
  test(`recovers from ${model}`, async ({ fixtureOrigin }, info) => {
    const context = await launch(
      info.outputPath('profile'),
      '.output/chrome-mv3-e2e',
    );
    try {
      const worker = await configure(context, { ...mock, model });
      const site = await openPage(context, fixtureOrigin + '/react');
      const popup = await openPopup(context);
      await translate(popup);
      await expect(done(site)).toHaveText(text.done);
      const [start, retry, ...rest] = await requestTimes(worker);
      expect(rest).toHaveLength(0);
      expect(retry! - start!).toBeGreaterThanOrEqual(delay - 5);
    } finally {
      await context.close();
    }
  });
}

test('shows and links to settings on a fatal error', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context, { ...mock, model: 'mock-auth' });
    const site = await openPage(context, fixtureOrigin + '/article');
    const popup = await openPopup(context);
    await translate(popup);
    const alert = site.locator('mnt-indicator').getByRole('alert');
    await expect(alert).toHaveText(/key|ключ/i);
    expect(await requestTimes(worker)).toHaveLength(1);
    await shot(site, 'fatal-error');
    const settings = site
      .locator('mnt-indicator')
      .getByRole('button', { name: /^(Settings|Настройки)$/ });
    await settings.click();
    await expect
      .poll(async () => {
        const active = await worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({
            active: true,
            lastFocusedWindow: true,
          });
          return tab?.id;
        });
        for (const page of context.pages()) {
          if (!/\/options\.html(?:#.*)?$/.test(page.url())) continue;
          const id = await page.evaluate(
            async () => (await chrome.tabs.getCurrent())?.id,
          );
          if (id === active) return page.url();
        }
        return '';
      })
      .toMatch(/\/options\.html(?:#.*)?$/);
  } finally {
    await context.close();
  }
});

test('reassembles the long fixture and follows the glossary through real Codex', async ({
  fixtureOrigin,
}, info) => {
  test.skip(
    process.env.MNT_PHASE4_REAL_CODEX !== '1',
    'Explicit opt-in for the real engine',
  );
  test.setTimeout(85_000);
  const { profile, auth } = await installBridge(info, true);
  const context = await launch(profile, '.output/chrome-mv3-local-e2e');
  try {
    const worker = await configure(
      context,
      {
        ...local,
        model: process.env.MNT_REAL_CODEX_MODEL ?? 'gpt-6.2-sol',
      },
      'border',
      'es',
      'bilingual',
      [
        {
          id: 'harbor-log',
          term: 'harbor log',
          translation: 'cuaderno portuario',
          targetLang: 'es',
          caseSensitive: false,
        },
      ],
    );
    await worker.evaluate(() => {
      chrome.runtime.onConnect.addListener((port) => {
        if (port.name !== 'page-session') return;
        port.onMessage.addListener((value) => {
          if (value.type === 'translate')
            for (const { src } of value.segments)
              performance.mark('mnt-source-part', { detail: src.length });
        });
      });
    });
    const site = await openPage(context, fixtureOrigin + '/long');
    const popup = await openPopup(context);
    const started = Date.now();
    await translate(popup);
    const translated = site.locator('#field-notes mnt-t');
    await expect(translated).toHaveCount(1, { timeout: 70_000 });
    const details = {
      partLengths: await worker.evaluate(() =>
        performance
          .getEntriesByName('mnt-source-part')
          .map((entry) => (entry as PerformanceMark).detail),
      ),
      glossary: await translated
        .locator('strong')
        .textContent()
        .catch(() => null),
      plainFallback: await translated.getAttribute('data-mnt-plain'),
      links: await translated.locator('a[href="#archive"]').count(),
      elapsedMs: Date.now() - started,
    };
    console.log(JSON.stringify(details));
    expect(details.partLengths).toHaveLength(2);
    expect(details.glossary?.toLowerCase()).toContain('cuaderno portuario');
    expect(details.plainFallback).toBeNull();
    expect(details.links).toBe(1);
  } finally {
    await context.close();
    await rm(auth, { recursive: true, force: true });
  }
});

test('cancels the active package when its source block is removed', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context, { ...mock, model: 'mock-removal' });
    const site = await openPage(context, fixtureOrigin + '/long');
    const popup = await openPopup(context);
    await translate(popup);
    await expect.poll(() => requestTimes(worker)).toHaveLength(1);
    await site.locator('#field-notes').evaluate((node) => node.remove());
    await expect
      .poll(() =>
        worker.evaluate(
          () => performance.getEntriesByName('mnt-mock-abort').length,
        ),
      )
      .toBe(1);
    await site.locator('main').evaluate((node) => {
      const text = document.createElement('p');
      text.textContent = 'New article text';
      node.append(text);
    });
    await expect(site.locator('mnt-t')).toHaveText('weN elcitra txet');
    expect(await requestTimes(worker)).toHaveLength(2);
  } finally {
    await context.close();
  }
});

test('marks tool calls as untranslated and continues to process new blocks', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context, {
      ...mock,
      model: 'mock-engine_tool_call',
    });
    const site = await openPage(context, fixtureOrigin + '/long');
    const popup = await openPopup(context);
    await translate(popup);
    await expect(done(site)).toHaveText(/Not translated: 2|Не переведено: 2/);
    await expect(site.locator('mnt-t')).toHaveCount(0);
    await expect(site.locator('mnt-indicator').getByRole('alert')).toHaveCount(
      0,
    );
    await site.locator('main').evaluate((node) => {
      const text = document.createElement('p');
      text.textContent = 'New article text';
      node.append(text);
    });
    await expect(done(site)).toHaveText(/Not translated: 3|Не переведено: 3/);
    expect(await requestTimes(worker)).toHaveLength(2);
  } finally {
    await context.close();
  }
});
