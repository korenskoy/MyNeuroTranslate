import { storage } from 'wxt/utils/storage';
import { browser } from 'wxt/browser';
import type { GlossaryEntry, Settings } from './types';

import { defaultSettings } from './defaults';

export { defaultSettings } from './defaults';

export function migrateSettings(
  value: Partial<Settings>,
  locale: string,
): Settings {
  const defaults = defaultSettings(value.targetLang || locale);
  return {
    ...defaults,
    ...value,
    version: 1,
    display: { ...defaults.display, ...value.display },
    auto: { ...defaults.auto, ...value.auto },
    limits: { ...defaults.limits, ...value.limits },
    cache: { ...defaults.cache, ...value.cache },
  };
}

const locale = () => browser.i18n.getUILanguage();
export const settingsItem = storage.defineItem<Settings>('local:settings', {
  version: 4,
  fallback: defaultSettings(locale()),
  migrations: {
    2: (value: Partial<Settings>) => migrateSettings(value, locale()),
    3: (value: Partial<Settings>) => migrateSettings(value, locale()),
    4: (value: Partial<Settings>) => migrateSettings(value, locale()),
  },
});
export const glossaryItem = storage.defineItem<GlossaryEntry[]>(
  'local:glossary',
  { version: 1, fallback: [] },
);

export function updateSettings(update: (current: Settings) => Settings) {
  return withSettingsLock(async () => {
    const next = update(await settingsItem.getValue());
    await settingsItem.setValue(next);
    return next;
  });
}

export type ProfileAssignment = 'pageProfileId' | 'popupProfileId';

export function assignProfile(field: ProfileAssignment, id: string) {
  return updateSettings((current) => ({
    ...current,
    [field]: current.profiles.some((profile) => profile.id === id) ? id : '',
  }));
}

export async function withSettingsLock<T>(
  operation: () => Promise<T>,
): Promise<T> {
  return await navigator.locks.request('myneurotranslate-settings', operation);
}
