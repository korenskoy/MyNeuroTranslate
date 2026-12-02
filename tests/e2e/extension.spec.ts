import { expect, test } from '@playwright/test';
import { extensionOrigin, launch, messagesFor } from './fixtures';

// eslint-disable-next-line no-empty-pattern
test('Chrome loads the unpacked extension, service worker and popup', async ({}, testInfo) => {
  const context = await launch(
    testInfo.outputPath('profile'),
    '.output/chrome-mv3',
  );
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    expect(worker.url()).toBe(`${extensionOrigin}/background.js`);
    const page = await context.newPage();
    await page.goto(`${extensionOrigin}/popup.html`);
    const message = await messagesFor(page);
    await expect(
      page.getByRole('button', {
        name: message('chooseProvider'),
      }),
    ).toBeVisible();

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('main')).toHaveCSS(
        'background-color',
        colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(34, 36, 32)',
      );
    }

    await page.setViewportSize({ width: 728, height: 128 });
    await page.goto(`${extensionOrigin}/options.html`);
    await expect(
      page.getByRole('heading', { name: 'MyNeuroTranslate' }),
    ).toBeVisible();
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator('body')).toHaveCSS(
        'background-color',
        colorScheme === 'light' ? 'rgb(247, 246, 242)' : 'rgb(26, 27, 25)',
      );
    }
  } finally {
    await context.close();
  }
});
