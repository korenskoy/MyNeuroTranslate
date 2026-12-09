import { expect, type Page, type Worker } from '@playwright/test';
import { resolve } from 'node:path';
import { extensionOrigin, launch } from './fixtures';
import {
  configure,
  mock,
  openPage,
  openPopup,
  test,
  text,
  translate,
} from './page-fixtures';

const pricedMock = { ...mock, price: { inputPer1M: 40, outputPer1M: 100 } };
const pageStatus = (site: Page) =>
  site.locator('mnt-indicator').getByRole('status');
const requests = (worker: Worker) =>
  worker.evaluate(
    () => performance.getEntriesByName('mnt-mock-request').length,
  );
const again = /^(Translate again|Перевести заново)$/;
const proceed = /^(Translate anyway|Перевести всё равно)$/;

async function shot(page: Page, name: string, selector: string) {
  if (process.env.UPDATE_PHASE5_SCREENSHOTS !== '1') return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator(selector).screenshot({
      path: resolve(
        'docs/screenshots/phase-5',
        name + '-' + colorScheme + '.png',
      ),
      animations: 'disabled',
    });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('reuses page translations, forces a refresh, confirms the page limit and clears cache', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context, pricedMock);
    const url = fixtureOrigin + '/react';
    const site = await openPage(context, url);
    const popup = await openPopup(context);
    await expect(popup.locator('footer')).toHaveText(/\$0[.,]00.*\$0[.,]00/);
    await translate(popup);
    await expect(pageStatus(site)).toHaveText(text.done);
    await expect(site.locator('mnt-indicator aside .caption')).toHaveText(
      /\$0[.,]0[1-9]\d*/,
    );
    await shot(site, 'indicator-cost', 'mnt-indicator aside');
    await expect(popup.locator('footer')).not.toHaveText(
      /\$0[.,]00.*\$0[.,]00/,
    );
    await shot(popup, 'popup-spending', 'main');
    const initial = await requests(worker);
    expect(initial).toBeGreaterThan(0);

    await popup.close();
    await site.close();
    const revisit = await openPage(context, url);
    const controls = await openPopup(context);
    await translate(controls);
    await expect(revisit.locator('mnt-t').first()).toBeVisible({
      timeout: 1500,
    });
    await expect(pageStatus(revisit)).toHaveText(text.done, { timeout: 1500 });
    expect(await requests(worker)).toBe(initial);

    await controls.getByRole('button', { name: again }).click();
    await expect.poll(() => requests(worker)).toBeGreaterThan(initial);
    await expect(pageStatus(revisit)).toHaveText(text.done);
    const refreshed = await requests(worker);

    const options = await context.newPage();
    await options.setViewportSize({ width: 960, height: 580 });
    await options.goto(extensionOrigin + '/options.html#usage');
    const monthly = options.getByLabel(/Monthly limit|Месячный лимит/);
    await monthly.fill('0.01');
    await monthly.press('Tab');
    await expect(controls.locator('footer')).toHaveClass(/warning/);
    await expect(options.getByRole('table')).toContainText(pricedMock.model);
    await shot(options, 'options-usage', 'body');
    const download = options.waitForEvent('download');
    await options
      .getByRole('button', { name: /Export CSV|Экспорт CSV/ })
      .click();
    expect((await download).suggestedFilename()).toBe(
      'myneurotranslate-usage.csv',
    );

    await controls.getByRole('button', { name: again }).click();
    await expect(controls.getByRole('dialog')).toContainText(
      /Monthly limit|Месячный лимит/,
    );
    expect(await requests(worker)).toBe(refreshed);
    await shot(controls, 'popup-limit', 'main');
    await controls.getByRole('button', { name: proceed }).click();
    await expect.poll(() => requests(worker)).toBeGreaterThan(refreshed);
    await expect(pageStatus(revisit)).toHaveText(text.done);

    await options.getByRole('link', { name: /^(Cache|Кэш)$/ }).click();
    const entries = options.locator('dl dd').nth(0);
    await expect(entries).toHaveText(/[1-9]/);
    await expect(options.locator('dl dd').nth(2)).toHaveText(/[1-9]/);
    await expect(options.locator('dl dd').nth(3)).toHaveText(
      /≈ \$0[.,]0[1-9]\d*/,
    );
    await shot(options, 'options-cache', 'body');
    const clear = options.getByRole('button', {
      name: /Clear cache|Очистить кэш/,
    });
    await clear.click();
    await expect(options.getByRole('status')).toHaveText(
      /Delete all|Удалить все/,
    );
    await clear.click();
    await expect(entries).toHaveText('0');

    await options
      .getByRole('link', { name: /^(Providers|Провайдеры)$/ })
      .click();
    await options
      .getByRole('button', { name: /Add profile|Добавить профиль/ })
      .click();
    await options.getByLabel(/Preset|Пресет/).selectOption('custom');
    await options
      .getByLabel(/API address|Адрес API/)
      .fill('http://127.0.0.1:8765/v1');
    await options
      .getByLabel(/Profile name|Название профиля/)
      .fill('Fixture API');
    await options
      .getByRole('button', {
        name: /Enter model ID manually|Ввести ID модели вручную/,
      })
      .click();
    await options.getByLabel(/^(Model|Модель)$/).fill('fixture-chat');
    await options.getByLabel(/Input price|Цена входа/).fill('2');
    await options.getByLabel(/Output price|Цена выхода/).fill('5');
    await shot(options, 'options-custom-price', 'body');
    await options.getByRole('button', { name: /^(Save|Сохранить)$/ }).click();
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const { settings } = await chrome.storage.local.get('settings');
          return (
            settings as { profiles: { model: string; price?: unknown }[] }
          ).profiles.find(({ model }) => model === 'fixture-chat')?.price;
        }),
      )
      .toEqual({ inputPer1M: 2, outputPer1M: 5 });
  } finally {
    await context.close();
  }
});

test('caches whole popup translations and requires confirmation for another text over the limit', async ({
  fixtureOrigin,
}, info) => {
  const context = await launch(
    info.outputPath('profile'),
    '.output/chrome-mv3-e2e',
  );
  try {
    const worker = await configure(context, pricedMock);
    await openPage(context, fixtureOrigin + '/article');
    const popup = await openPopup(context);
    const input = popup.getByLabel(
      /Original text|Source text|Исходный текст|Оригинал/,
    );
    const source =
      'The harbor is calm and the bright ferry is ready to take its passengers across the bay.';
    const button = popup.getByRole('button', {
      name: /^(Translate|Перевести)$/,
    });
    await input.fill(source);
    await button.click();
    await expect(popup.locator('.result')).toContainText('ehT robrah si mlac');
    await expect(button).toBeEnabled({ timeout: 10_000 });
    const first = await requests(worker);
    expect(first).toBe(1);
    const footer = await popup.locator('footer').textContent();
    expect(footer).not.toMatch(/\$0[.,]00.*\$0[.,]00/);
    await button.click();
    await expect(button).toBeEnabled({ timeout: 1500 });
    await expect(popup.locator('.result')).toContainText('ehT robrah si mlac');
    expect(await requests(worker)).toBe(first);
    await expect(popup.locator('footer')).toHaveText(footer!);

    await worker.evaluate(async () => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({
        settings: { ...(settings as object), limits: { dailyUsd: 0 } },
      });
    });
    await input.fill(source + ' There are no clouds in the sky.');
    await button.click();
    const confirmation = popup.getByRole('dialog');
    await expect(confirmation).toContainText(/Daily limit|Дневной лимит/);
    await popup.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await requests(worker)).toBe(first);
    await button.click();
    await confirmation.getByRole('button', { name: proceed }).click();
    await expect(popup.locator('.result')).toContainText('ehT robrah si mlac');
    await expect(button).toBeEnabled({ timeout: 10_000 });
    expect(await requests(worker)).toBe(first + 1);
    await expect(popup.locator('footer')).not.toHaveText(footer!);
  } finally {
    await context.close();
  }
});
