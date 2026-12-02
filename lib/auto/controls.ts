import { browser } from 'wxt/browser';
import { allSites, sitePattern, type SiteChoice } from './policy';
import type { AutoChange } from './registrations';

export async function setSiteRule(origin: string, rule: SiteChoice) {
  if (rule === 'always' && !(await requestHost(sitePattern(origin))))
    return false;
  return await send({ type: 'setSiteRule', origin, rule });
}

export async function setGlobalAuto(enabled: boolean) {
  if (enabled && !(await requestHost(allSites))) return false;
  return await send({ type: 'setGlobalAuto', enabled });
}

function requestHost(pattern: string) {
  return browser.permissions.request({ origins: [pattern] }).catch(() => false);
}

async function send(change: AutoChange): Promise<boolean> {
  const result: unknown = await browser.runtime.sendMessage(change);
  if (typeof result !== 'boolean')
    throw new Error('Auto translation settings could not be saved');
  return result;
}
