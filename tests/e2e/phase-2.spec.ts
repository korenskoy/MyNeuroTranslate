import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { nativeHost } from '../../lib/messaging/native';
import { fakeEngine, quote } from '../fixtures/bridge';
import { extensionOrigin, launch, messagesFor } from './fixtures';
import { configure, local } from './page-fixtures';

async function screenshots(page: Page, name: string) {
  const phase =
    process.env.UPDATE_PHASE6_SCREENSHOTS === '1' &&
    name.endsWith('bridge-missing')
      ? 'phase-6'
      : process.env.UPDATE_PHASE2_SCREENSHOTS === '1'
        ? 'phase-2'
        : undefined;
  if (!phase) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator(name.startsWith('popup') ? 'main' : 'body').screenshot({
      path: resolve(
        'docs/screenshots',
        phase,
        name + '-' + colorScheme + '.png',
      ),
      animations: 'disabled',
    });
  }
}

async function installFakeBridge(data: string, profile: string, fake: string) {
  const hosts = resolve(profile, 'NativeMessagingHosts');
  const launcher = resolve(data, 'native-launcher');
  await mkdir(hosts, { recursive: true });
  await writeFile(
    launcher,
    [
      '#!/bin/sh',
      'export MNT_CODEX_BIN=' + quote(fake),
      'export MNT_BRIDGE_DATA=' + quote(data),
      'export CODEX_HOME=' + quote(resolve(data, 'unused-auth')),
      'exec ' +
        quote(process.execPath) +
        ' --disable-warning=ExperimentalWarning ' +
        quote(resolve('bridge/host.ts')),
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  await writeFile(
    resolve(hosts, nativeHost + '.json'),
    JSON.stringify({
      name: nativeHost,
      description: 'Phase 2 native host fixture',
      path: launcher,
      type: 'stdio',
      allowed_origins: [extensionOrigin + '/'],
    }),
  );
}

for (const installed of [true, false]) {
  test(
    'shows the local profile with bridge ' +
      (installed ? 'installed' : 'missing'),
    // eslint-disable-next-line no-empty-pattern
    async ({}, testInfo) => {
      const manifest = JSON.parse(
        await readFile('.output/chrome-mv3/manifest.json', 'utf8'),
      );
      expect(manifest.permissions).not.toContain('nativeMessaging');
      expect(manifest.optional_permissions).toContain('nativeMessaging');
      const profile = testInfo.outputPath('profile');
      const data = testInfo.outputPath('bridge');
      if (installed) {
        await mkdir(data, { recursive: true });
        await installFakeBridge(data, profile, await fakeEngine(data, 'codex'));
      }
      const context = await launch(profile, '.output/chrome-mv3-local-e2e');
      try {
        const popup = await context.newPage();
        await popup.setViewportSize({ width: 440, height: 560 });
        await popup.goto(extensionOrigin + '/popup.html');
        const message = await messagesFor(popup);
        const options = await context.newPage();
        await options.setViewportSize({ width: 960, height: 670 });
        await options.goto(extensionOrigin + '/options.html');
        await options
          .getByRole('button', { name: message('addProfile') })
          .click();
        await options.getByLabel(message('preset')).selectOption('codex');
        await options
          .getByLabel(message('profileName'))
          .fill(message('localCodex'));
        await expect(options.getByLabel(message('apiAddress'))).toHaveCount(0);
        await expect(options.getByLabel(message('apiKey'))).toHaveCount(0);
        if (!installed) {
          await expect(options.getByRole('status')).toContainText(
            'npm run bridge:install',
          );
          const retry = options.getByRole('button', {
            name: message('checkAgain'),
          });
          await retry.click();
          await expect(options.getByRole('status')).toContainText(
            'npm run bridge:install',
          );
          const install = options.getByRole('status');
          await expect(install.getByRole('code')).toHaveText(
            'npm run bridge:install',
          );
          await expect(
            install.getByRole('button', { name: message('copy'), exact: true }),
          ).toBeEnabled();
          await screenshots(options, 'options-bridge-missing');
          await configure(context, local);
          await popup.getByLabel(message('targetLanguage')).selectOption('es');
          await popup
            .getByLabel(message('sourceText'))
            .fill('Hello, my friend.');
          await popup.getByLabel(message('sourceText')).press('Control+Enter');
          await expect(popup.getByRole('alert')).toHaveText(
            message('bridgeMissing'),
          );
          await expect(popup.getByRole('code')).toHaveText(
            'npm run bridge:install',
          );
          if (process.env.UPDATE_PHASE6_SCREENSHOTS === '1')
            await screenshots(popup, 'popup-bridge-missing');
          return;
        }
        await expect(
          options.getByText(/(?:Bridge|Мост) 0\.1\.0.*0\.172\.0/),
        ).toBeVisible();
        await options
          .getByLabel(message('model'), { exact: true })
          .selectOption('fixture');
        await options.getByLabel(message('localEffort')).selectOption('low');
        await options
          .getByRole('button', { name: message('testProfile'), exact: true })
          .click();
        await expect(options.getByRole('status')).toHaveText(
          /^(Connected · \d+ ms|Подключено · \d+ мс)$/,
        );
        await screenshots(options, 'options-bridge-found');
        await options.getByRole('button', { name: message('save') }).click();
        await expect(
          options.getByRole('button', {
            name: message('editProfile') + ' · ' + message('localCodex'),
          }),
        ).toHaveText(message('edit'));
        await popup.getByLabel(message('targetLanguage')).selectOption('es');
        await popup.getByLabel(message('sourceText')).fill('Hello, my friend.');
        await popup.getByLabel(message('sourceText')).press('Control+Enter');
        await expect(popup.locator('.result')).toHaveText('Hola, amigo.');
        await expect(
          popup.getByRole('button', { name: message('copy'), exact: true }),
        ).toBeVisible();
        await screenshots(popup, 'popup-local-result');
      } finally {
        await context.close();
      }
    },
  );
}
