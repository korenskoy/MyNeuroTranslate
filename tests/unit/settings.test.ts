import { expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

it('uses the browser locale and leaves the second language unset for English', async () => {
  vi.spyOn(fakeBrowser.i18n, 'getUILanguage').mockReturnValue('en-GB');
  const { defaultSettings, settingsItem } = await import('../../lib/settings');
  expect(await settingsItem.getValue()).toMatchObject({
    targetLang: 'en-GB',
    secondLang: '',
  });
  expect(defaultSettings('ru')).toMatchObject({
    targetLang: 'ru',
    secondLang: 'en',
  });
});

it('migrates stored v1 settings and preserves existing preferences', async () => {
  vi.resetModules();
  await fakeBrowser.storage.local.set({
    settings: {
      targetLang: 'pt-BR',
      popupProfileId: 'previous',
      display: { mode: 'replace' },
    },
    settings$: { v: 1 },
    secrets: { previous: 'test-key' },
  });
  const { settingsItem } = await import('../../lib/settings');
  expect(await settingsItem.getValue()).toMatchObject({
    version: 1,
    targetLang: 'pt-BR',
    secondLang: 'en',
    popupProfileId: 'previous',
    profiles: [],
    display: { mode: 'replace', style: 'border', indicator: true },
  });
  expect(await settingsItem.getMeta()).toMatchObject({ v: 4 });
  expect((await fakeBrowser.storage.local.get('secrets')).secrets).toEqual({
    previous: 'test-key',
  });
});
