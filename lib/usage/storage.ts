import { storage } from 'wxt/utils/storage';
import type { ProviderProfile, Settings } from '../settings/types';
import {
  addCharges,
  exceededLimit,
  limitApplies,
  localDay,
  pruneUsage,
  usageSummary,
  type Charge,
  type UsageLedger,
} from './accounting';

export const usageItem = storage.defineItem<UsageLedger>('local:usage', {
  fallback: { rows: {}, cache: {} },
});

async function update(change: (ledger: UsageLedger) => void) {
  await navigator.locks.request('myneurotranslate-usage', async () => {
    const ledger = structuredClone(await usageItem.getValue());
    change(ledger);
    await usageItem.setValue(ledger);
  });
}

export const recordCharges = (profile: ProviderProfile, items: Charge[]) =>
  update((ledger) => addCharges(ledger, profile.preset, items));

export function recordHits(
  hits: number,
  savedUsd: number,
  privateWindow: boolean,
) {
  if (!hits || privateWindow) return Promise.resolve();
  return update((ledger) => {
    const stats = (ledger.cache[localDay()] ??= { hits: 0, savedUsd: 0 });
    stats.hits += hits;
    stats.savedUsd += savedUsd;
  });
}

export const cleanUsage = () => update(pruneUsage);

export async function checkLimit(
  limits: Settings['limits'],
  profile: ProviderProfile,
) {
  if (limits.dailyUsd === undefined && limits.monthlyUsd === undefined) return;
  if (limitApplies(profile))
    return exceededLimit(limits, usageSummary(await usageItem.getValue()));
}
