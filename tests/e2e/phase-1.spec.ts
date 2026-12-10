import { chromium, expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { extensionOrigin, launch, messagesFor } from './fixtures';

async function screenshots(page: Page, name: string) {
  if (process.env.UPDATE_PHASE1_SCREENSHOTS !== '1') return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator(name.startsWith('popup') ? 'main' : 'body').screenshot({
      path: resolve(
        'docs/screenshots/phase-1',
        name + '-' + colorScheme + '.png',
      ),
      animations: 'disabled',
    });
  }
}

test('opens the toolbar popup at 440 px without horizontal scrolling', async ({
  browserName,
}, info) => {
  const context = await chromium.launchPersistentContext(
    info.outputPath('profile'),
    {
      channel: browserName,
      viewport: null,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--load-extension=' + resolve('.output/chrome-mv3')],
    },
  );
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const options = await context.newPage();
    await options.goto(extensionOrigin + '/options.html');
    await options.bringToFront();
    await worker.evaluate(() => chrome.action.openPopup());
    await expect
      .poll(() =>
        options.evaluate(() => {
          const popup = chrome.extension.getViews({ type: 'popup' })[0];
          if (!popup) return null;
          const main = popup.document.querySelector('main');
          if (!main) return null;
          const root = popup.document.documentElement;
          return {
            content: main.getBoundingClientRect().width,
            fits:
              root.clientWidth >= 440 && root.scrollWidth === root.clientWidth,
          };
        }),
      )
      .toEqual({ content: 440, fits: true });
  } finally {
    await context.close();
  }
});

// eslint-disable-next-line no-empty-pattern
test('creates a profile, streams translation, aborts on close and shows an auth error', async ({}, testInfo) => {
  const context = await launch(
    testInfo.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 440, height: 560 });
    await popup.goto(extensionOrigin + '/popup.html');
    const message = await messagesFor(popup);
    const chooseProvider = popup.getByRole('button', {
      name: message('chooseProvider'),
    });
    await expect(chooseProvider).toBeVisible();
    await expect(
      popup.getByRole('button', {
        name: message('pageTranslate'),
        exact: true,
      }),
    ).toBeDisabled();
    await expect(popup.getByText(message('pageUnavailable'))).toBeVisible();
    await screenshots(popup, 'popup-no-provider');
    const optionsUrl = extensionOrigin + '/options.html';
    await chooseProvider.click();
    await expect
      .poll(() =>
        context.pages().some((page) => page.url().startsWith(optionsUrl)),
      )
      .toBe(true);
    const options = context
      .pages()
      .find((page) => page.url().startsWith(optionsUrl))!;
    await options.goto(optionsUrl + '#providers');
    await options.setViewportSize({ width: 960, height: 650 });

    await options.getByRole('button', { name: message('addProfile') }).click();
    await options.getByLabel(message('profileName')).fill('Anthropic');
    await options
      .getByLabel(message('apiKey'))
      .fill('local-screenshot-placeholder');
    await options.getByRole('button', { name: message('manualModel') }).click();
    await options
      .getByLabel(message('model'), { exact: true })
      .fill('claude-sonnet-5-5');
    await screenshots(options, 'options-form');
    await options.getByLabel(message('preset')).selectOption('mock');
    await options.getByLabel(message('profileName')).fill('Test translator');
    await options.getByRole('button', { name: message('loadModels') }).click();
    await options.getByLabel(message('findModel')).fill('translate');
    await expect(
      options.getByLabel(message('model'), { exact: true }).locator('option'),
    ).toHaveCount(2);
    await options
      .getByLabel(message('model'), { exact: true })
      .selectOption('mock-translate');
    await options
      .getByRole('button', { name: message('testProfile'), exact: true })
      .click();
    await expect(options.getByRole('status')).toHaveText(
      /^(Connected · \d+ ms|Подключено · \d+ мс)$/,
    );
    await options.getByRole('button', { name: message('save') }).click();
    await expect(
      options.getByLabel(message('popupProfile')).locator('option:checked'),
    ).toHaveText('Test translator');
    await screenshots(options, 'options-list');

    await expect(popup.getByLabel(message('sourceText'))).toBeVisible();
    await screenshots(popup, 'popup-empty');
    await popup.getByLabel(message('targetLanguage')).selectOption('es');
    const input = 'The quick brown fox jumps over the lazy dog.';
    const translation = 'ehT kciuq nworb xof spmuj revo eht yzal god.';
    await popup.getByLabel(message('sourceText')).fill(input);
    await expect(popup.locator('#detected')).toHaveText(/English|английск/i);
    await popup.getByLabel(message('sourceText')).press('Control+Enter');
    const liveResult = popup.locator('.result');
    await expect(popup.getByRole('progressbar')).toBeVisible();
    await screenshots(popup, 'popup-translating');
    await expect(liveResult).toContainText(translation.slice(0, 10));
    await expect(liveResult).not.toHaveAttribute('aria-live', /.+/);
    await expect(popup.getByRole('progressbar')).toBeVisible();
    await expect(liveResult).toHaveText(translation);
    await expect(
      popup.getByRole('button', { name: message('copy'), exact: true }),
    ).toBeVisible();
    await screenshots(popup, 'popup-result');

    await popup.getByLabel(message('sourceText')).fill('');
    await expect(liveResult).toHaveCount(0);

    await popup.getByLabel(message('sourceText')).fill('Clear this text');
    await popup
      .getByRole('button', { name: message('clear'), exact: true })
      .click();
    await expect(popup.getByLabel(message('sourceText'))).toHaveValue('');

    await worker.evaluate(() => {
      const abort = AbortController.prototype.abort;
      Reflect.set(globalThis, 'phase1Aborts', 0);
      AbortController.prototype.abort = function (reason?: unknown) {
        Reflect.set(
          globalThis,
          'phase1Aborts',
          Number(Reflect.get(globalThis, 'phase1Aborts')) + 1,
        );
        return abort.call(this, reason);
      };
    });
    const longInput = 'Cancel this translation now. '.repeat(24);
    const longTranslation = 'lecnaC siht noitalsnart won. '.repeat(24);
    await popup.getByLabel(message('sourceText')).fill(longInput);
    await popup
      .getByRole('button', { name: message('translate'), exact: true })
      .click();
    await expect(liveResult).toContainText(longTranslation.slice(0, 10));
    await expect(popup.getByRole('progressbar')).toBeVisible();
    await popup.close();
    await expect
      .poll(() =>
        worker.evaluate(() => Number(Reflect.get(globalThis, 'phase1Aborts'))),
      )
      .toBeGreaterThan(0);

    const reopened = await context.newPage();
    await reopened.goto(extensionOrigin + '/popup.html');
    await reopened.setViewportSize({ width: 440, height: 560 });
    await expect(reopened.getByLabel(message('sourceText'))).toHaveValue(
      longInput,
    );
    const restoredResult = reopened.locator('.result');
    await expect(restoredResult).toContainText(longTranslation.slice(0, 10));
    const partial = (await restoredResult.textContent()) ?? '';
    expect(longTranslation.startsWith(partial)).toBe(true);
    expect(partial.length).toBeLessThan(longTranslation.length);

    await options
      .getByRole('button', {
        name: message('editProfile') + ' · Test translator',
      })
      .click();
    await options
      .getByLabel(message('model'), { exact: true })
      .fill('mock-auth');
    await options.getByRole('button', { name: message('save') }).click();
    await expect(options.getByText('Mock · mock-auth')).toBeVisible();
    await reopened.getByLabel(message('sourceText')).fill(input);
    await reopened
      .getByRole('button', { name: message('translate'), exact: true })
      .click();
    await expect(reopened.getByRole('alert')).toHaveText(message('errorAuth'));
    await expect(reopened.getByLabel(message('sourceText'))).toHaveValue(input);
    await expect(
      reopened.getByRole('button', { name: message('pageRetry'), exact: true }),
    ).toBeEnabled();
    await screenshots(reopened, 'popup-error');

    for (const [colorScheme, background] of [
      ['light', 'rgb(255, 255, 255)'],
      ['dark', 'rgb(0, 0, 0)'],
    ] as const) {
      await reopened.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await expect(reopened.locator('main')).toHaveCSS(
        'background-color',
        background,
      );
      expect(
        await reopened.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(440);
    }

    const remove = options
      .getByRole('button', { name: /Delete Test translator|Удалить профиль/ })
      .first();
    await remove.click();
    const dialog = options.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await options.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
    await remove.click();
    await dialog
      .getByRole('button', { name: message('delete'), exact: true })
      .click();
    await expect(remove).toHaveCount(0);
    await expect(
      reopened.getByRole('button', { name: message('chooseProvider') }),
    ).toBeVisible();

    await options.goto(optionsUrl + '#about');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await options.bringToFront();
    await options
      .getByRole('button', { name: message('diagnosticsCopy') })
      .click();
    await expect(
      options.getByText(message('copied'), { exact: true }),
    ).toBeVisible();
    const report = await options.evaluate(() => navigator.clipboard.readText());
    expect(JSON.parse(report)).toMatchObject({
      errors: [{ operation: 'text', provider: 'mock', code: 'auth' }],
    });
    expect(report).not.toContain(input);

    await options
      .getByRole('button', { name: message('diagnosticsClear') })
      .click();
    await expect(
      options.getByRole('button', { name: message('diagnosticsCopy') }),
    ).toBeDisabled();
  } finally {
    await context.close();
  }
});
