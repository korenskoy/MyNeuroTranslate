import { browser, type Browser } from 'wxt/browser';
import { settingsItem, withSettingsLock } from '../settings';
import {
  allSites,
  reconcileAutoPermissions,
  siteOrigin,
  sitePattern,
  type SiteChoice,
} from './policy';

const id = 'mnt-auto';
export const hasHostPermission = (pattern: string) =>
  browser.permissions.contains({ origins: [pattern] });

export type AutoChange =
  | { type: 'setSiteRule'; origin: string; rule: SiteChoice }
  | { type: 'setGlobalAuto'; enabled: boolean };

export function isAutoChange(value: unknown): value is AutoChange {
  if (!value || typeof value !== 'object') return false;
  const change = value as Record<string, unknown>;
  return change.type === 'setGlobalAuto'
    ? typeof change.enabled === 'boolean'
    : change.type === 'setSiteRule' &&
        typeof change.origin === 'string' &&
        siteOrigin(change.origin) === change.origin &&
        ['manual', 'always', 'never'].some((rule) => rule === change.rule);
}

export async function applyAutoRegistrations(
  scripting: {
    getRegisteredContentScripts(
      filter: Browser.scripting.ContentScriptFilter,
    ): Promise<Browser.scripting.RegisteredContentScript[]>;
    registerContentScripts(
      scripts: Browser.scripting.RegisteredContentScript[],
    ): Promise<void>;
    updateContentScripts(
      scripts: Browser.scripting.RegisteredContentScript[],
    ): Promise<void>;
    unregisterContentScripts(
      filter: Browser.scripting.ContentScriptFilter,
    ): Promise<void>;
  },
  matches: string[],
) {
  const [registered] = await scripting.getRegisteredContentScripts({
    ids: [id],
  });
  if (!matches.length) {
    if (registered) await scripting.unregisterContentScripts({ ids: [id] });
    return;
  }
  const script: Browser.scripting.RegisteredContentScript = {
    id,
    matches,
    js: ['content-scripts/content.js'],
    runAt: 'document_idle',
    persistAcrossSessions: true,
  };
  if (!registered) await scripting.registerContentScripts([script]);
  else if (
    JSON.stringify(registered.matches?.slice().sort()) !==
      JSON.stringify(matches) ||
    registered.persistAcrossSessions === false
  )
    await scripting.updateContentScripts([script]);
}

export function reconcileAuto(change?: AutoChange) {
  return withSettingsLock(async () => {
    const current = await settingsItem.getValue();
    let desired = current;
    if (change?.type === 'setSiteRule') {
      const { origin, rule } = change;
      if (rule === 'always' && !(await hasHostPermission(sitePattern(origin))))
        return false;
      const siteRules = { ...current.siteRules };
      const revokedSites = { ...current.autoAccess.revokedSites };
      delete revokedSites[origin];
      if (rule === 'manual') delete siteRules[origin];
      else siteRules[origin] = rule;
      desired = {
        ...current,
        siteRules,
        autoAccess: { ...current.autoAccess, revokedSites },
      };
    } else if (change?.type === 'setGlobalAuto') {
      if (change.enabled && !(await hasHostPermission(allSites))) return false;
      desired = {
        ...current,
        auto: { ...current.auto, allForeign: change.enabled },
        autoAccess: { ...current.autoAccess, globalRevoked: false },
      };
    }
    const { settings, matches } = await reconcileAutoPermissions(
      desired,
      hasHostPermission,
    );
    const granted =
      change?.type === 'setSiteRule' && change.rule === 'always'
        ? settings.siteRules[change.origin] === 'always'
        : change?.type === 'setGlobalAuto' && change.enabled
          ? settings.auto.allForeign
          : true;
    if (!granted) return false;
    await applyAutoRegistrations(browser.scripting, matches);
    if (JSON.stringify(current) !== JSON.stringify(settings))
      await settingsItem.setValue(settings);
    return true;
  });
}

export function registerAutoTranslation() {
  const reconcile = () => {
    void reconcileAuto().catch((error: unknown) =>
      console.warn('Auto translation registration failed', error),
    );
  };
  browser.runtime.onInstalled.addListener(reconcile);
  browser.runtime.onStartup.addListener(reconcile);
  browser.permissions.onRemoved.addListener(reconcile);
}
