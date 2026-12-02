import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';

export default defineBackground(() => {
  const workerId = crypto.randomUUID();

  browser.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message === 'instance') respond(workerId);
  });

  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'sse') return;
    const abort = new AbortController();
    port.onDisconnect.addListener(() => abort.abort());
    port.onMessage.addListener((url: string) => {
      if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\/sse$/.test(url)) return;
      void (async () => {
        try {
          const response = await fetch(url, { signal: abort.signal });
          if (!response.ok || !response.body)
            throw new Error(`HTTP ${response.status}`);
          const reader = response.body
            .pipeThrough(new TextDecoderStream())
            .getReader();
          while (true) {
            const { done, value } = await reader.read();
            port.postMessage(
              done ? { done: true, workerId } : { value, workerId },
            );
            if (done) break;
          }
        } catch (error) {
          if (!abort.signal.aborted) port.postMessage({ error: String(error) });
        }
      })();
    });
  });

  const inject = (tabId: number) =>
    browser.scripting.executeScript({
      target: { tabId },
      files: ['content-scripts/content.js'],
    });
  browser.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.activeTab === undefined) return;
    void inject(message.activeTab).then(
      () => respond('injected'),
      (error: Error) => respond(error.message),
    );
    return true;
  });
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.create({
      id: 'inject',
      title: 'Phase 0: inject probe',
      contexts: ['page'],
    });
  });
  browser.contextMenus.onClicked.addListener((_info, tab) => {
    if (tab?.id !== undefined) void inject(tab.id);
  });
});
