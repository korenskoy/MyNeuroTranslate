import { browser } from 'wxt/browser';

const result = document.getElementById('result')!;
function action(id: string, run: () => Promise<unknown>) {
  document.getElementById(id)!.addEventListener('click', () => {
    void run().then(
      (value) => (result.textContent = String(value)),
      (error: Error) => (result.textContent = error.message),
    );
  });
}

action('active', async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  return browser.runtime.sendMessage({ activeTab: tab?.id });
});
action('grant', () =>
  browser.permissions.request({ origins: ['http://127.0.0.1/*'] }),
);
action('native', () =>
  browser.permissions.request({ permissions: ['nativeMessaging'] }),
);
