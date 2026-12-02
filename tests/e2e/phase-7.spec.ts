import { expect, type Page } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { extensionOrigin, launch } from './fixtures';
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

const screenshotRoot = 'docs/store/screenshots';

async function storeShots(page: Page, name: string) {
  if (process.env.UPDATE_PHASE7_STORE !== '1') return;
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({
      path: `${screenshotRoot}/${name}-${colorScheme}.png`,
      animations: 'disabled',
    });
  }
}

test('measures translation of 5000 blocks over CDP', async ({
  fixtureOrigin,
}, info) => {
  test.skip(process.env.MNT_PHASE7_PERFORMANCE !== '1', 'Opt-in profiler');
  test.setTimeout(120_000);
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    await configure(context, { ...mock, model: 'mock-performance' });
    const site = await openPage(context, fixtureOrigin + '/performance');
    const popup = await openPopup(context);
    const cdp = await context.newCDPSession(site);
    const usedBytes = async () => {
      const heap = await cdp.send('Runtime.getHeapUsage');
      return (
        heap.usedSize +
        (heap.embedderHeapUsedSize ?? 0) +
        (heap.backingStorageSize ?? 0)
      );
    };
    await cdp.send('HeapProfiler.collectGarbage');
    const baseline = await usedBytes();
    let peak = baseline;
    type TraceEvent = {
      name: string;
      pid: number;
      tid: number;
      ts: number;
      dur?: number;
    };
    const events: TraceEvent[] = [];
    cdp.on('Tracing.dataCollected', ({ value }) =>
      events.push(...(value as unknown as TraceEvent[])),
    );
    await cdp.send('Tracing.start', {
      categories:
        'devtools.timeline,disabled-by-default-devtools.timeline,toplevel,blink.user_timing',
      transferMode: 'ReportEvents',
    });

    await cdp.send('Runtime.evaluate', {
      expression: "performance.mark('mnt-perf-renderer')",
    });
    await translate(popup);
    let running = true;
    const sample = (async () => {
      while (running) {
        peak = Math.max(peak, await usedBytes());
        await delay(100);
      }
    })();
    try {
      const result = await cdp.send('Runtime.evaluate', {
        expression: `(async () => {
          for (let index = 0; index < 5000; index += 30) {
            const end = Math.min(index + 29, 4999);
            document.getElementById('block-' + index).scrollIntoView();
            const block = document.getElementById('block-' + end);
            if (block.querySelector('mnt-t')) continue;
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                observer.disconnect();
                reject(new Error('Block ' + end + ' did not translate'));
              }, 5000);
              const observer = new MutationObserver(() => {
                if (!block.querySelector('mnt-t')) return;
                observer.disconnect();
                clearTimeout(timer);
                resolve();
              });
              observer.observe(block, { childList: true });
            });
          }
          return document.querySelectorAll('main mnt-t').length;
        })()`,
        returnByValue: true,
        awaitPromise: true,
      });
      expect(result.exceptionDetails).toBeUndefined();
      expect(result.result.value).toBe(5000);
    } finally {
      running = false;
      await sample;
    }
    const complete = new Promise<void>((resolve) =>
      cdp.once('Tracing.tracingComplete', () => resolve()),
    );
    await cdp.send('Tracing.end');
    await complete;
    await cdp.send('HeapProfiler.collectGarbage');
    const retained = await usedBytes();
    const thread = events.find(({ name }) => name === 'mnt-perf-renderer');
    expect(thread).toBeDefined();
    const durations = events
      .filter(
        (event) =>
          event.pid === thread?.pid &&
          event.tid === thread?.tid &&
          /^(?:RunTask|ThreadControllerImpl::RunTask)$/.test(event.name) &&
          event.dur !== undefined,
      )
      .map(({ dur }) => dur! / 1000)
      .sort((a, b) => b - a);
    if (!durations.length)
      console.log([
        ...new Set(
          events
            .filter(
              ({ pid, tid, dur }) =>
                pid === thread?.pid && tid === thread?.tid && dur !== undefined,
            )
            .map(({ name }) => name),
        ),
      ]);
    expect(durations.length).toBeGreaterThan(0);
    const report = {
      tasks: durations.length,
      longestMs: durations.slice(0, 5),
      baselineBytes: baseline,
      peakBytes: peak,
      retainedBytes: retained,
      retainedDeltaBytes: retained - baseline,
    };
    console.log(JSON.stringify(report));
    await info.attach('performance', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json',
    });
    expect(durations[0]).toBeLessThanOrEqual(50);
    expect(retained - baseline).toBeLessThanOrEqual(50_000_000);
  } finally {
    await context.close();
  }
});

const samples = [
  {
    name: 'article',
    term: 'Fenwick Observatory',
    translation: 'Observatorio Fenwick',
    selector: 'h1 mnt-t',
  },
  {
    name: 'documentation',
    term: 'access token',
    translation: 'token de acceso',
    selector: 'mnt-t strong',
  },
  {
    name: 'readme',
    term: 'Paper Kite',
    translation: undefined,
    selector: 'h1 mnt-t',
  },
  {
    name: 'forum',
    term: 'trellis',
    translation: 'tutor de jardín',
    selector: 'blockquote p mnt-t',
  },
  {
    name: 'shop',
    term: 'warm light',
    translation: 'luz cálida',
    selector: 'mnt-t em',
  },
];

test('assesses five page fixtures through real Codex', async ({
  fixtureOrigin,
}, info) => {
  test.skip(process.env.MNT_PHASE7_REAL_CODEX !== '1', 'Opt-in real engine');
  test.setTimeout(180_000);
  const { profile, auth } = await installBridge(info, true);
  const context = await launch(profile, '.output/chrome-mv3-local-e2e');
  try {
    const worker = await configure(
      context,
      {
        ...local,
        name: 'Codex',
        model: process.env.MNT_REAL_CODEX_MODEL ?? 'gpt-6.2-sol',
      },
      'border',
      'es',
      'bilingual',
      samples.map(({ name, term, translation }) => ({
        id: name,
        term,
        translation,
        targetLang: translation ? 'es' : undefined,
        caseSensitive: false,
      })),
    );
    await worker.evaluate(() => {
      let calls = 0;
      const connect = chrome.runtime.connectNative.bind(chrome.runtime);
      chrome.runtime.connectNative = (host) => {
        const port = connect(host);
        const send = port.postMessage.bind(port);
        port.postMessage = (message) => {
          if (message.type === 'translate') {
            if (++calls > 10) throw new Error('Codex quality request limit');
            performance.mark('mnt-quality-call');
          }
          send(message);
        };
        return port;
      };
      chrome.runtime.onConnect.addListener((port) => {
        if (port.name !== 'page-session') return;
        port.onMessage.addListener((message) => {
          if (message.type === 'translate')
            for (const { id } of message.segments)
              performance.mark('mnt-quality-source', { detail: id });
        });
        const send = port.postMessage.bind(port);
        port.postMessage = (message) => {
          if (message.type === 'segment' || message.type === 'segmentError')
            performance.mark('mnt-quality-result', { detail: message });
          send(message);
        };
      });
    });
    for (const { name, term, translation, selector } of samples) {
      await worker.evaluate(() => {
        performance.clearMarks('mnt-quality-source');
        performance.clearMarks('mnt-quality-result');
      });
      const site = await openPage(context, fixtureOrigin + '/' + name, 800);
      await site.setViewportSize({ width: 1280, height: 800 });
      const popup = await openPopup(context);
      const start = Date.now();
      await translate(popup);
      await expect(site.locator('mnt-t').first()).toBeVisible({
        timeout: 30_000,
      });
      const firstMs = Date.now() - start;
      await expect(
        site.locator('mnt-indicator').getByRole('status'),
      ).toHaveText(text.done, { timeout: 30_000 });
      const finishedMs = Date.now() - start;
      const stats = await worker.evaluate(() => {
        const marks = (kind: string) =>
          performance.getEntriesByName(
            'mnt-quality-' + kind,
          ) as PerformanceMark[];
        const results = marks('result').map(({ detail }) => detail);
        return {
          source: new Set(marks('source').map(({ detail }) => detail)).size,
          valid: new Set(
            results
              .filter((entry) => entry.type === 'segment' && !entry.plain)
              .map(({ id }) => id),
          ).size,
          calls: marks('call').length,
        };
      });
      const glossary = await site.locator(selector).first().textContent();
      const rendered = await site.locator('mnt-t').allTextContents();
      const report = {
        name,
        ...stats,
        firstMs,
        finishedMs,
        term,
        expected: translation ?? term,
        glossary,
        rendered,
      };
      console.log(JSON.stringify(report));
      await info.attach(name, {
        body: JSON.stringify(report, null, 2),
        contentType: 'application/json',
      });
      expect(stats.source).toBeGreaterThan(0);
      expect(stats.valid).toBeGreaterThan(0);
      if (name === 'article' || name === 'documentation')
        await storeShots(site, name);
      await popup.close();
      await site.close();
    }
    const calls = await worker.evaluate(
      () => performance.getEntriesByName('mnt-quality-call').length,
    );
    expect(calls).toBeGreaterThanOrEqual(samples.length);
    expect(calls).toBeLessThanOrEqual(10);

    if (process.env.UPDATE_PHASE7_STORE === '1') {
      const options = await context.newPage();
      await options.goto(extensionOrigin + '/options.html#display');
      await expect(options.locator('.preview')).toBeVisible();
      await storeShots(options, 'display');
    }
  } finally {
    try {
      await context.close();
    } finally {
      await rm(auth, { recursive: true, force: true });
    }
  }
});

test('migrates existing API keys out of shared extension storage', async ({
  fixtureOrigin,
}, info) => {
  const build = '.output/chrome-mv3-e2e';
  const profile = info.outputPath('profile');
  const first = await launch(profile, build);
  try {
    const worker = await configure(first);
    await worker.evaluate(() =>
      chrome.storage.local.set({ secrets: { previous: 'test-key' } }),
    );
  } finally {
    await first.close();
  }

  const context = await launch(profile, build);
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const options = await context.newPage();
    await options.goto(extensionOrigin + '/options.html#providers');
    await expect
      .poll(() => worker.evaluate(() => chrome.storage.local.get('secrets')))
      .toEqual({});
    const site = await openPage(context, fixtureOrigin + '/article');
    expect(
      await worker.evaluate(async (url) => {
        const tab = (await chrome.tabs.query({ url }))[0]!;
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: tab.id! },
          func: async () =>
            (await indexedDB.databases()).map(({ name }) => name),
        });
        return execution?.result;
      }, site.url()),
    ).not.toContain('mnt-credentials');

    expect(
      await options.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const open = indexedDB.open('mnt-credentials');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const get = db
                .transaction('credentials')
                .objectStore('credentials')
                .get('api-keys');
              get.onerror = () => reject(get.error);
              get.onsuccess = () => {
                resolve(get.result);
                db.close();
              };
            };
          }),
      ),
    ).toEqual({ previous: 'test-key' });
  } finally {
    await context.close();
  }
});
