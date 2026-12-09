import {
  expect,
  type Page,
  test as base,
  type BrowserContext,
  type TestInfo,
} from '@playwright/test';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { defaultSettings } from '../../lib/settings/defaults';
import { nativeHost } from '../../lib/messaging/native';
import type {
  GlossaryEntry,
  ProviderProfile,
  Settings,
} from '../../lib/settings/types';
import { fakeEngine, quote } from '../fixtures/bridge';
import { extensionOrigin } from './fixtures';

export const pages =
  'article documentation news readme forum shop react shadow'.split(' ');
const popupUrl = extensionOrigin + '/popup.html';
export const mock: ProviderProfile = {
  id: 'phase3',
  name: 'Fixture',
  kind: 'mock',
  preset: 'mock',
  model: 'mock-translate',
  params: {},
};
export const local: ProviderProfile = {
  ...mock,
  kind: 'local',
  preset: 'codex',
  model: 'fixture',
  params: { localEffort: 'low' },
};
export const text = {
  translate: /^(Translate page|Перевести страницу)$/,
  restore: /^(Show original|Показать оригинал)$/,
  retry: /^(Retry|Повторить)$/,
  force: /^(Translate anyway|Всё равно перевести)$/,
  progress: /^(Translation: \d+ of \d+|Перевод: \d+ из \d+)$/,
  done: /^(Translation ready|Перевод готов)$/,
};

export const test = base.extend<{ fixtureOrigin: string }>({
  // eslint-disable-next-line no-empty-pattern
  fixtureOrigin: async ({}, use) => {
    const server = createServer((req, res) => {
      const name = req.url?.split('?')[0]?.slice(1);
      if (name === 'performance') {
        const blocks = Array.from({ length: 5000 }, (_, index) => {
          const variant = ['north', 'east', 'south', 'west'][index % 4];
          return `<p id="block-${index}">A bright <strong>star</strong> rises in the ${variant} before dusk in record ${index}.</p>`;
        }).join('');
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>5000 blocks</title>
          <style>html{overflow-anchor:none}p{height:44px;margin:0}</style><main>${blocks}</main></html>`);
        return;
      }
      let file: string;
      if (name === 'fixture.css') {
        file = 'tests/fixtures/pages/fixture.css';
        res.setHeader('Content-Type', 'text/css');
      } else if (name === 'react-app.js') {
        file = '.spikes-tmp/phase-3-fixtures/react-app.js';
        res.setHeader('Content-Type', 'text/javascript');
      } else if (name && (pages.includes(name) || name === 'long')) {
        file = `tests/fixtures/pages/${name}.html`;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (name === 'documentation')
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'none'; style-src 'self'; require-trusted-types-for 'script'; trusted-types 'none'",
          );
      } else {
        res.writeHead(404).end();
        return;
      }
      void readFile(file).then(
        (data) => res.end(data),
        () => res.writeHead(500).end(),
      );
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('No fixture address');
      await use(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    }
  },
});

export async function configure(
  context: BrowserContext,
  profile = mock,
  style: Settings['display']['style'] = 'border',
  target = 'es',
  mode: Settings['display']['mode'] = 'bilingual',
  glossary: GlossaryEntry[] = [],
) {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker'));
  const settings = {
    ...defaultSettings(target),
    secondLang: 'en',
    popupProfileId: profile.id,
    pageProfileId: profile.id,
    profiles: [profile],
    display: { mode, style, indicator: true },
  };
  await worker.evaluate(
    ({ settings, glossary }) =>
      navigator.locks.request('myneurotranslate-settings', () =>
        chrome.storage.local.set({ settings, settings$: { v: 4 }, glossary }),
      ),
    { settings, glossary },
  );
  return worker;
}

export async function openPage(
  context: BrowserContext,
  url: string,
  height = 850,
) {
  const site = await context.newPage();
  await site.setViewportSize({ width: 1050, height });
  await site.goto(url);
  await site.bringToFront();
  return site;
}

export async function openPopup(context: BrowserContext) {
  const worker = context.serviceWorkers()[0]!;
  const tabId = await worker.evaluate(
    async () =>
      (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]
        ?.id,
  );
  const page = await context.newPage();
  // A toolbar popup keeps the underlying tab active. Headless Chromium defers
  // loading an inactive extension tab, so bind the test popup to that tab.
  if (tabId !== undefined)
    await page.addInitScript((id) => {
      if (location.protocol !== 'chrome-extension:' || !chrome.tabs) return;
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = ((filter: chrome.tabs.QueryInfo) =>
        filter.active && filter.lastFocusedWindow
          ? chrome.tabs.get(id).then((tab) => [tab])
          : query(filter)) as typeof chrome.tabs.query;
    }, tabId);
  await page.setViewportSize({ width: 440, height: 520 });
  await page.goto(popupUrl);
  return page;
}

export async function translate(popup: Page) {
  const button = popup.getByRole('button', {
    name: text.translate,
    exact: true,
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(
    popup.getByRole('button', { name: text.restore, exact: true }),
  ).toBeEnabled();
}

export async function installBridge(info: TestInfo, real: boolean) {
  const data = info.outputPath('bridge');
  const profile = info.outputPath('profile');
  const hosts = resolve(profile, 'NativeMessagingHosts');
  const launcher = resolve(data, 'launcher');
  const auth = resolve(data, 'auth');
  await mkdir(hosts, { recursive: true });
  await mkdir(auth, { recursive: true });
  if (real) {
    const copied = resolve(auth, 'auth.json');
    await copyFile(resolve(homedir(), '.codex/auth.json'), copied);
    await chmod(copied, 0o600);
  }
  const codex = real
    ? (process.env.MNT_REAL_CODEX_BIN ?? 'codex')
    : await fakeEngine(data, 'codex');
  await writeFile(
    launcher,
    [
      '#!/bin/sh',
      'export MNT_CODEX_BIN=' + quote(codex),
      'export MNT_BRIDGE_DATA=' + quote(data),
      'export CODEX_HOME=' + quote(auth),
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
      description: 'Page translation fixture',
      path: launcher,
      type: 'stdio',
      allowed_origins: [extensionOrigin + '/'],
    }),
  );
  return { profile, auth };
}
