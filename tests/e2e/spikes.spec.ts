import { expect } from '@playwright/test';
import { resolve } from 'node:path';
import { events } from '../../spikes/browser/sse-server.mjs';
import {
  chromeId,
  extensionOrigin,
  installEcho,
  launch,
  nativeHost,
  sitePattern,
  test,
} from './fixtures';

const probeBuild = '.spikes-tmp/browser/chrome-mv3';

test('S2 delivers a 90-second stream over one background worker', async ({
  origin,
}, testInfo) => {
  test.setTimeout(115_000);
  const context = await launch(testInfo.outputPath('profile'), probeBuild);
  try {
    const page = await context.newPage();
    await page.goto(`${extensionOrigin}/popup.html`);
    const stream = await page.evaluate(async (url) => {
      const initialId = await chrome.runtime.sendMessage('instance');
      const result = await new Promise<{
        elapsed: number;
        data: string;
        ids: string[];
      }>((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'sse' });
        const start = performance.now();
        const ids = new Set<string>();
        let data = '';
        port.onMessage.addListener((message) => {
          if (message.error) {
            reject(new Error(message.error));
            port.disconnect();
            return;
          }
          ids.add(message.workerId);
          if (message.done) {
            resolve({
              elapsed: performance.now() - start,
              data,
              ids: [...ids],
            });
            port.disconnect();
          } else {
            data += message.value;
          }
        });
        port.onDisconnect.addListener(() =>
          reject(new Error('SSE port disconnected')),
        );
        port.postMessage(url);
      });
      return {
        ...result,
        initialId,
        finalId: await chrome.runtime.sendMessage('instance'),
      };
    }, `${origin}/sse`);
    expect(stream.data).toBe(
      Array.from({ length: events }, (_, i) => `data: ${i + 1}\n\n`).join(''),
    );
    expect(stream.elapsed).toBeGreaterThanOrEqual(89_500);
    expect(stream.ids).toEqual([stream.initialId]);
    expect(stream.finalId).toBe(stream.initialId);
  } finally {
    await context.close();
  }
});

test('S3 executes and persists a runtime content script after granting site access', async ({
  origin,
}, testInfo) => {
  const profile = testInfo.outputPath('profile');
  const context = await launch(profile);
  try {
    const cdp = await context.browser()!.newBrowserCDPSession();
    try {
      expect(
        await cdp.send('Extensions.loadUnpacked', {
          path: resolve(probeBuild),
        }),
      ).toEqual({ id: chromeId });
    } finally {
      await cdp.detach();
    }
    const popup = await context.newPage();
    await popup.goto(`${extensionOrigin}/popup.html`);
    const site = await context.newPage();
    await site.goto(origin);
    const tabId = await popup.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (tab?.id === undefined)
        throw new Error(`Missing fixture tab for ${url}`);
      return tab.id;
    }, origin);
    await expect(
      popup.evaluate(
        (tabId) =>
          chrome.scripting.executeScript({
            target: { tabId },
            files: ['content-scripts/content.js'],
          }),
        tabId,
      ),
    ).rejects.toThrow(/permission|access/i);

    // Chromium's own extension settings grant access without automating a native dialog.
    const settings = await context.newPage();
    await settings.goto('chrome://extensions/');
    await settings.evaluate(
      ({ id, pattern }) => {
        const api = chrome as typeof chrome & {
          developerPrivate: {
            addHostPermission(
              extensionId: string,
              host: string,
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
      { id: chromeId, pattern: sitePattern },
    );
    await popup.bringToFront();
    await popup.locator('#grant').click();
    await expect(popup.locator('#result')).toHaveText('true');

    await popup.evaluate(
      async ({ tabId, matches }) => {
        const js = ['content-scripts/content.js'];
        await chrome.scripting.executeScript({ target: { tabId }, files: js });
        await chrome.scripting.registerContentScripts([
          { id: 'fixture', matches, js, persistAcrossSessions: true },
        ]);
      },
      { tabId, matches: [sitePattern] },
    );
    await expect(site.locator('html')).toHaveAttribute(
      'data-phase0-injection',
      'yes',
    );
  } finally {
    await context.close();
  }

  const restarted = await launch(profile);
  try {
    const popup = await restarted.newPage();
    await popup.goto(`${extensionOrigin}/popup.html`);
    await expect
      .poll(() =>
        popup.evaluate(() => chrome.scripting.getRegisteredContentScripts()),
      )
      .toMatchObject([
        { id: 'fixture', matches: [sitePattern], persistAcrossSessions: true },
      ]);
    const site = await restarted.newPage();
    await site.goto(origin);
    await expect(site.locator('html')).toHaveAttribute(
      'data-phase0-injection',
      'yes',
    );
  } finally {
    await restarted.close();
  }
});

// eslint-disable-next-line no-empty-pattern
test('S5 Chromium receives an echo and a stream from the native host', async ({}, testInfo) => {
  const profile = testInfo.outputPath('profile');
  await installEcho(profile);
  const context = await launch(
    profile,
    '.spikes-tmp/browser/chrome-mv3-native-e2e',
  );
  try {
    const page = await context.newPage();
    await page.goto(`${extensionOrigin}/popup.html`);
    const messages = await page.evaluate(
      (host) =>
        new Promise<unknown[]>((resolve, reject) => {
          const messages: unknown[] = [];
          const port = chrome.runtime.connectNative(host);
          port.onDisconnect.addListener(() =>
            reject(
              new Error(
                chrome.runtime.lastError?.message ?? 'Native port disconnected',
              ),
            ),
          );
          port.onMessage.addListener((message) => {
            messages.push(message);
            if (message.type === 'done') {
              resolve(messages);
              port.disconnect();
            }
          });
          port.postMessage({ value: 'Привет' });
        }),
      nativeHost,
    );
    expect(messages).toEqual([
      { type: 'echo', value: 'Привет' },
      ...['one', 'two', 'three'].map((chunk) => ({ type: 'delta', chunk })),
      { type: 'done' },
    ]);
  } finally {
    await context.close();
  }
});
