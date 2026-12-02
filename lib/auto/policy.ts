import { sameLanguage } from '../i18n';
import type { Settings } from '../settings/types';

export const allSites = '<all_urls>';
export type SiteChoice = 'manual' | 'always' | 'never';

export function siteOrigin(value: string) {
  try {
    const { protocol, origin, username, password } = new URL(value);
    if (
      (protocol === 'http:' || protocol === 'https:') &&
      !username &&
      !password
    )
      return origin;
  } catch {
    return undefined;
  }
}

export function sitePattern(origin: string) {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}

export function wantsAutoTranslation(settings: Settings, origin: string) {
  const rule = settings.siteRules[origin];
  if (rule === 'never') return false;
  return rule === 'always' || settings.auto.allForeign;
}

export function allowsAutoLanguage(
  language: string,
  target: string,
  known: string[],
) {
  return (
    !!language &&
    ![target, ...known].some((code) => sameLanguage(language, code))
  );
}

export async function reconcileAutoPermissions(
  settings: Settings,
  hasPermission: (pattern: string) => Promise<boolean>,
) {
  const access = {
    ...settings.autoAccess,
    revokedSites: { ...settings.autoAccess.revokedSites },
  };
  const siteRules = { ...settings.siteRules };
  const global = settings.auto.allForeign && (await hasPermission(allSites));
  if (settings.auto.allForeign && !global) access.globalRevoked = true;
  for (const [origin, rule] of Object.entries(siteRules)) {
    if (rule !== 'always') continue;
    if (
      siteOrigin(origin) !== origin ||
      (!global && !(await hasPermission(sitePattern(origin))))
    ) {
      delete siteRules[origin];
      access.revokedSites[origin] = true;
    }
  }
  return {
    settings: {
      ...settings,
      siteRules,
      auto: { ...settings.auto, allForeign: global },
      autoAccess: access,
    },
    matches: global
      ? ['*://*/*']
      : [
          ...new Set(
            Object.keys(siteRules)
              .filter((origin) => siteRules[origin] === 'always')
              .map(sitePattern),
          ),
        ].sort(),
  };
}
