import type { Settings } from './types';

export function defaultSettings(locale: string): Settings {
  return {
    version: 1,
    targetLang: locale,
    secondLang: new Intl.Locale(locale).language === 'en' ? '' : 'en',
    pageProfileId: '',
    popupProfileId: '',
    profiles: [],
    display: { mode: 'bilingual', style: 'border', indicator: true },
    auto: { allForeign: false, knownLangs: [] },
    siteRules: {},
    autoAccess: { globalRevoked: false, revokedSites: {} },
    limits: {},
    cache: { enabled: true, maxMb: 50, ttlDays: 30 },
  };
}
