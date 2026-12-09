import {
  expect,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromeId, extensionOrigin, launch } from './fixtures';
import {
  configure,
  mock,
  openPage,
  openPopup,
  test,
  text,
  translate,
} from './page-fixtures';
import type en from '../../public/_locales/en/messages.json';

const build = '.output/chrome-mv3-e2e';
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };
const optionsUrl = extensionOrigin + '/options.html';
const priced = { ...mock, price: { inputPer1M: 40, outputPer1M: 100 } };

const requestCount = (worker: Worker) =>
  worker.evaluate(
    () => performance.getEntriesByName('mnt-mock-request').length,
  );

async function messages(page: Page) {
  const translations = await page.evaluate(() =>
    Object.fromEntries(
      [
        'siteThis',
        'sitePermissionRevoked',
        'siteAlways',
        'globalAuto',
        'add',
        'knownLanguages',
        'targetLanguage',
        'welcomeNext',
        'welcomeClose',
        'welcomeSettings',
        'welcomeFinish',
        'addProfile',
        'profileName',
        'preset',
        'loadModels',
        'model',
        'testProfile',
        'save',
        'glossaryAdd',
        'glossaryTerm',
        'glossaryTranslation',
        'glossaryCase',
        'siteAddress',
        'siteRule',
        'usageMonthly',
        'displayPreset',
        'displayIndicator',
        'pageModeBilingual',
        'pageModeReplace',
      ].map((key) => [key, chrome.i18n.getMessage(key)]),
    ),
  );
  return (key: keyof typeof en) => translations[key]!;
}

async function grantHost(context: BrowserContext, pattern: string) {
  const settings = await context.newPage();
  try {
    await settings.goto('chrome://extensions/');
    await settings.evaluate(
      ({ id, pattern }) => {
        const api = chrome as typeof chrome & {
          developerPrivate: {
            addHostPermission(
              id: string,
              pattern: string,
              callback: () => void,
            ): void;
          };
        };
        return new Promise<void>((resolve, reject) => {
          api.developerPrivate.addHostPermission(id, pattern, () => {
            const error = chrome.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve();
          });
        });
      },
      { id: chromeId, pattern },
    );
  } finally {
    await settings.close();
  }
}

async function install(context: BrowserContext) {
  const cdp = await context.browser()!.newBrowserCDPSession();
  try {
    expect(
      await cdp.send('Extensions.loadUnpacked', { path: resolve(build) }),
    ).toEqual({ id: chromeId });
  } finally {
    await cdp.detach();
  }
}

async function shot(page: Page, name: string, locator = 'body') {
  if (process.env.UPDATE_PHASE6_SCREENSHOTS !== '1') return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator(locator).screenshot({
      path: resolve(
        'docs/screenshots/phase-6',
        name + '-' + colorScheme + '.png',
      ),
      animations: 'disabled',
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('always rule persists across restart and revocation disables it', async ({
  fixtureOrigin,
}, info) => {
  const profile = info.outputPath('profile');
  const url = fixtureOrigin.replace('127.0.0.1', 'localhost') + '/article';
  const origin = new URL(url).origin;
  const pattern = 'http://localhost/*';
  const context = await launch(profile);
  try {
    await install(context);
    const worker = await configure(context);
    await expect
      .poll(() =>
        worker.evaluate(
          (pattern) => chrome.permissions.contains({ origins: [pattern] }),
          pattern,
        ),
      )
      .toBe(false);
    await grantHost(context, pattern);
    const options = await context.newPage();
    await options.goto(optionsUrl + '#sites');
    const t = await messages(options);
    await options.getByLabel(t('siteAddress')).fill(origin);
    await options.getByRole('button', { name: t('add'), exact: true }).click();
    await expect(options.getByText(origin, { exact: true })).toBeVisible();
    // The simulated popup has no toolbar activeTab grant. The site rule grants host access first.
    const site = await openPage(context, url);
    await expect(site.locator('mnt-t').first()).toBeVisible();
    const popup = await openPopup(context);
    const rule = popup.getByLabel(t('siteThis'), { exact: true });
    await expect(rule).toHaveValue('always');
    await rule.selectOption('manual');
    await expect
      .poll(() =>
        worker.evaluate(() =>
          chrome.scripting.getRegisteredContentScripts({ ids: ['mnt-auto'] }),
        ),
      )
      .toEqual([]);
    await rule.selectOption('always');
    await expect(rule).toHaveValue('always');
    await expect
      .poll(() =>
        worker.evaluate(async () =>
          chrome.scripting.getRegisteredContentScripts({ ids: ['mnt-auto'] }),
        ),
      )
      .toEqual([
        expect.objectContaining({
          matches: [pattern],
          persistAcrossSessions: true,
        }),
      ]);
    await shot(popup, 'popup-site-rule', 'main');
    await site.reload();
    await expect(site.locator('mnt-t').first()).toBeVisible();
  } finally {
    await context.close();
  }

  const restarted = await launch(profile);
  try {
    const site = await openPage(restarted, url);
    await expect(site.locator('mnt-t').first()).toBeVisible();
    const options = await restarted.newPage();
    await options.goto(optionsUrl + '#sites');
    const t = await messages(options);
    expect(
      await options.evaluate(
        (pattern) => chrome.permissions.remove({ origins: [pattern] }),
        pattern,
      ),
    ).toBe(true);
    await expect(
      options.getByText(t('sitePermissionRevoked'), { exact: false }),
    ).toBeVisible();
    await expect(options.getByText(origin, { exact: true })).toBeVisible();
    await expect
      .poll(() =>
        options.evaluate(() =>
          chrome.scripting.getRegisteredContentScripts({ ids: ['mnt-auto'] }),
        ),
      )
      .toEqual([]);
    await site.reload();
    await expect(site.locator('mnt-t')).toHaveCount(0);
  } finally {
    await restarted.close();
  }
});

test('global mode respects a never rule, known language, and monthly limit', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(info.outputPath('profile'), build);
  try {
    const worker = await configure(context, priced);
    const options = await context.newPage();
    await options.setViewportSize({ width: 960, height: 660 });
    await options.goto(optionsUrl + '#sites');
    const t = await messages(options);
    const global = options.getByRole('switch', { name: t('globalAuto') });
    await expect(global).not.toBeChecked();
    await grantHost(context, '<all_urls>');
    await global.click();
    await expect(global).toBeChecked();

    await options.getByLabel(t('siteAddress')).fill(fixtureOrigin);
    await options.getByLabel(t('siteRule')).selectOption('never');
    await options.getByRole('button', { name: t('add'), exact: true }).click();
    await expect(
      options.getByText(fixtureOrigin, { exact: true }),
    ).toBeVisible();
    await shot(options, 'options-sites');
    const site = await openPage(context, fixtureOrigin + '/article');
    await site.waitForTimeout(600);
    expect(await requestCount(worker)).toBe(0);

    await options.locator('.settings-list button').click();
    await expect(options.getByText(fixtureOrigin, { exact: true })).toHaveCount(
      0,
    );
    await options.goto(optionsUrl + '#languages');
    await options.getByLabel(t('knownLanguages')).selectOption('en');
    await options.getByRole('button', { name: t('add'), exact: true }).click();
    const known = options.locator('.settings-list li');
    await expect(known).toHaveCount(1);
    await shot(options, 'options-languages');
    await site.reload();
    await site.waitForTimeout(600);
    expect(await requestCount(worker)).toBe(0);

    await known.getByRole('button').click();
    await expect(known).toHaveCount(0);
    await site.reload();
    await expect(site.locator('mnt-indicator').getByRole('status')).toHaveText(
      text.done,
    );
    const requests = await requestCount(worker);
    expect(requests).toBeGreaterThan(0);
    await options.goto(optionsUrl + '#usage');
    await expect(options.locator('tbody tr')).toHaveCount(1);
    const limit = options.getByLabel(t('usageMonthly'));
    await limit.fill('0');
    await limit.blur();
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const { settings } = await chrome.storage.local.get('settings');
          return (settings as { limits: { monthlyUsd?: number } }).limits
            .monthlyUsd;
        }),
      )
      .toBe(0);
    await shot(options, 'options-usage');
    await site.goto(fixtureOrigin + '/documentation');
    await site.waitForTimeout(600);
    await expect(site.locator('mnt-t')).toHaveCount(0);
    expect(await requestCount(worker)).toBe(requests);
    const popup = await openPopup(context);
    await popup
      .getByRole('button', { name: text.translate, exact: true })
      .click();
    await expect(popup.getByRole('dialog')).toContainText(
      /Monthly limit|Месячный лимит/,
    );
  } finally {
    await context.close();
  }
});

test('install opens setup and the first translation includes a term added in settings', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(info.outputPath('profile'));
  try {
    const welcome = context.waitForEvent('page', {
      predicate: async (page) => {
        await page.waitForURL(optionsUrl + '#welcome');
        return true;
      },
    });
    await install(context);
    const options = await welcome;
    await options.setViewportSize({ width: 960, height: 660 });
    const t = await messages(options);
    const next = options.getByRole('button', {
      name: t('welcomeNext'),
      exact: true,
    });
    await options.getByLabel(t('targetLanguage')).selectOption('es');
    await expect(next).toBeEnabled();
    await shot(options, 'welcome-1-language');
    await next.click();
    await options.getByRole('link', { name: t('welcomeClose') }).click();
    await expect(options).toHaveURL(optionsUrl + '#providers');
    await options.getByRole('link', { name: t('welcomeSettings') }).click();

    await options
      .getByRole('button', { name: t('addProfile'), exact: true })
      .click();
    await options.getByLabel(t('preset')).selectOption('mock');
    await options.getByLabel(t('profileName')).fill('Mock translator');
    await options
      .getByRole('button', { name: t('loadModels'), exact: true })
      .click();
    await options
      .getByLabel(t('model'), { exact: true })
      .selectOption('mock-translate');
    const saveProfile = options.getByRole('button', {
      name: t('save'),
      exact: true,
    });
    await expect(saveProfile).toBeDisabled();
    await options
      .getByRole('button', { name: t('testProfile'), exact: true })
      .click();
    await expect(saveProfile).toBeEnabled();
    await shot(options, 'welcome-2-connection');
    await saveProfile.click();
    await next.click();

    await options.getByRole('radio', { name: t('pageModeReplace') }).check();
    await shot(options, 'welcome-3-display');
    await next.click();
    await options.getByLabel(t('siteAddress')).fill(fixtureOrigin);
    await options.getByLabel(t('siteRule')).selectOption('never');
    await options.getByRole('button', { name: t('add'), exact: true }).click();
    await expect(options.locator('.settings-list')).toContainText(
      fixtureOrigin,
    );
    await shot(options, 'welcome-4-sites');
    await next.click();
    await expect(options.getByLabel(t('usageMonthly'))).toHaveValue('');
    await shot(options, 'welcome-5-article');
    await options.getByRole('button', { name: t('welcomeFinish') }).click();
    await expect(options).toHaveURL(optionsUrl + '#providers');
    await shot(options, 'options-providers');

    await options.goto(optionsUrl + '#display');
    await options.getByLabel(t('displayPreset')).selectOption('muted');
    await expect(
      options.getByRole('radio', { name: t('pageModeReplace') }),
    ).toBeChecked();
    await expect(options.locator('.preview')).toBeVisible();
    await options.getByRole('switch', { name: t('displayIndicator') }).click();
    await expect(
      options.getByRole('switch', { name: t('displayIndicator') }),
    ).not.toBeChecked();
    await options.getByRole('switch', { name: t('displayIndicator') }).click();
    await shot(options, 'options-display');
    await options.goto(optionsUrl + '#glossary');
    await options.getByRole('button', { name: t('glossaryAdd') }).click();
    await options.getByLabel(t('glossaryTerm')).fill('Fenwick');
    await options
      .getByLabel(t('glossaryTranslation'), { exact: true })
      .fill('Faro del norte');
    await options.getByRole('switch', { name: t('glossaryCase') }).click();
    await options.getByRole('button', { name: t('save'), exact: true }).click();
    await expect(options.getByRole('rowheader')).toHaveText('Fenwick');
    await shot(options, 'options-glossary');
    await options.goto(optionsUrl + '#about');
    const versionLabel = await options.evaluate(
      (value) => chrome.i18n.getMessage('aboutVersion', value),
      version,
    );
    await expect(
      options.getByText(versionLabel, { exact: true }),
    ).toBeVisible();
    await shot(options, 'options-about');

    const site = await openPage(context, fixtureOrigin + '/article');
    const popup = await openPopup(context);
    await expect(
      popup.getByRole('radio', { name: t('pageModeReplace') }),
    ).toBeChecked();
    await expect(popup.getByLabel(t('siteThis'))).toHaveValue('never');
    await popup.getByRole('radio', { name: t('pageModeBilingual') }).check();
    await translate(popup);
    await expect(site.locator('mnt-t').first()).toBeVisible();
    const worker = context.serviceWorkers()[0]!;
    const prompts = await worker.evaluate(() =>
      performance
        .getEntriesByName('mnt-mock-request')
        .map((mark) => (mark as PerformanceMark).detail as string),
    );
    expect(prompts).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /<glossary>\nFenwick → Faro del norte\n<\/glossary>/,
        ),
      ]),
    );
    await options.goto(optionsUrl + '#cache');
    await expect(options.locator('dd').first()).toHaveText(/[1-9]/);
    await shot(options, 'options-cache');
  } finally {
    await context.close();
  }
});
