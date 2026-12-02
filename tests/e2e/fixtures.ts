import { chromium, test as base, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createProbeServer } from '../../spikes/browser/sse-server.mjs';
import type en from '../../public/_locales/en/messages.json';

export const chromeId = 'eflljbehhcpmiaaligbcebpkoahmoigp';
export const extensionOrigin = `chrome-extension://${chromeId}`;
export const sitePattern = 'http://127.0.0.1/*';
export const nativeHost = 'org.example.myneurotranslate_spike';

export function launch(profile: string, build?: string) {
  return chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 380, height: 135 },
    args: build
      ? [`--load-extension=${resolve(build)}`]
      : ['--enable-unsafe-extension-debugging'],
  });
}

export async function messagesFor(page: Page) {
  const initialButton = page.getByRole('button', {
    name: /^(Choose a provider and model|Выбрать провайдера и модель)$/,
  });
  const language = (await initialButton.textContent())?.startsWith('Выбрать')
    ? 'ru'
    : 'en';
  const messages: typeof en = JSON.parse(
    readFileSync(resolve('public/_locales', language, 'messages.json'), 'utf8'),
  );
  return (key: keyof typeof en) => messages[key].message;
}

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export async function installEcho(profile: string) {
  const launcher = resolve(profile, 'echo-host');
  const hosts = resolve(profile, 'NativeMessagingHosts');
  await mkdir(hosts, { recursive: true });
  await writeFile(
    launcher,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(resolve('spikes/browser/native-echo.mjs'))} "$@"\n`,
    { mode: 0o700 },
  );
  await writeFile(
    resolve(hosts, `${nativeHost}.json`),
    JSON.stringify({
      name: nativeHost,
      description: 'Phase 0 echo host',
      path: launcher,
      type: 'stdio',
      allowed_origins: [`${extensionOrigin}/`],
    }),
  );
}

export const test = base.extend<{ origin: string }>({
  // eslint-disable-next-line no-empty-pattern
  origin: async ({}, use) => {
    const server = createProbeServer();
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Expected a TCP address');
      await use(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    }
  },
});
