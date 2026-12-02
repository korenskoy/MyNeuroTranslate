import type { TranslationRequest, Usage } from '../providers/types';
import type { Preset, ProviderProfile, Settings } from '../settings/types';
import { estimateTokens } from '../translate/tokens';
import { anthropicCost, modelPrice } from './prices';

export type Billing = 'api' | 'subscription' | 'free';
export type Charge = {
  model: string;
  billing: Billing;
  inputTokens: number;
  outputTokens: number;
  unknownTokens?: number;
  costUsd: number | null;
  estimated: boolean;
  requests: number;
};
export type UsageRow = Charge & {
  day: string;
  provider: Preset;
};
export type UsageLedger = {
  rows: Record<string, UsageRow>;
  cache: Record<string, { hits: number; savedUsd: number }>;
};
export type Spend = {
  usd: number;
  estimated: boolean;
  tokens: number;
  unknownTokens: number;
};
export type LimitWarning = { period: 'daily' | 'monthly'; usd: number };

export function charges(
  profile: ProviderProfile,
  prompt: TranslationRequest,
  output: string,
  reported?: Usage,
): Charge[] {
  const usage = reported ?? {
    inputTokens: estimateTokens(prompt.system) + estimateTokens(prompt.user),
    outputTokens: estimateTokens(output),
  };
  const entries = usage.iterations?.length
    ? usage.iterations
    : [{ ...usage, model: usage.model ?? profile.model }];
  return entries.map((entry, index) => {
    const subscription =
      profile.preset === 'codex' ||
      usage.billing === 'subscription' ||
      entry.billing === 'subscription';
    const price = modelPrice(profile, entry.model);
    const free =
      profile.preset === 'ollama' ||
      (price &&
        price.inputPer1M === 0 &&
        price.outputPer1M === 0 &&
        !entry.costUsd);
    const cached = Math.min(entry.inputTokens, entry.cacheReadInputTokens ?? 0);
    const priced =
      profile.preset === 'anthropic'
        ? anthropicCost(entry.model, entry)
        : undefined;
    const costUsd = subscription
      ? null
      : free
        ? 0
        : (entry.costUsd ??
          priced ??
          (price
            ? ((entry.inputTokens - cached) * price.inputPer1M +
                cached * (price.cachedInputPer1M ?? price.inputPer1M) +
                entry.outputTokens * price.outputPer1M) /
              1_000_000
            : null));
    return {
      model: entry.model,
      billing: subscription
        ? 'subscription'
        : free || (!price && costUsd === 0)
          ? 'free'
          : 'api',
      inputTokens:
        entry.inputTokens +
        (profile.preset === 'anthropic'
          ? (entry.cacheReadInputTokens ?? 0) +
            (entry.cacheCreationInputTokens ?? 0)
          : 0),
      outputTokens: entry.outputTokens,
      costUsd,
      estimated: !reported,
      requests: Number(index === 0),
    };
  });
}

export function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((value) => String(value).padStart(2, '0'))
    .join('-');
}

export function addCharges(
  ledger: UsageLedger,
  provider: Preset,
  items: Charge[],
  day = localDay(),
) {
  for (const item of items) {
    const key = JSON.stringify([day, provider, item.model, item.billing]);
    const old = ledger.rows[key];
    ledger.rows[key] = {
      ...item,
      day,
      provider,
      inputTokens: (old?.inputTokens ?? 0) + item.inputTokens,
      outputTokens: (old?.outputTokens ?? 0) + item.outputTokens,
      costUsd:
        old?.costUsd == null && item.costUsd === null
          ? null
          : (old?.costUsd ?? 0) + (item.costUsd ?? 0),
      unknownTokens:
        (old?.unknownTokens ?? 0) +
        (item.billing === 'api' && item.costUsd === null
          ? item.inputTokens + item.outputTokens
          : 0),
      requests: (old?.requests ?? 0) + item.requests,
      estimated: Boolean(old?.estimated || item.estimated),
    };
  }
}

export function spend(rows: readonly Charge[]): Spend {
  const total = { usd: 0, estimated: false, tokens: 0, unknownTokens: 0 };
  for (const row of rows) {
    if (row.billing === 'api') total.usd += row.costUsd ?? 0;
    const tokens = row.inputTokens + row.outputTokens;
    if (row.billing === 'subscription') total.tokens += tokens;
    if (row.billing === 'api')
      total.unknownTokens +=
        row.unknownTokens ?? (row.costUsd === null ? tokens : 0);
    total.estimated ||= row.estimated;
  }
  return total;
}

export function usageSummary(ledger: UsageLedger, day = localDay()) {
  const month = day.slice(0, 7);
  const rows = Object.values(ledger.rows).filter((row) =>
    row.day.startsWith(month),
  );
  rows.sort(
    (a, b) => b.day.localeCompare(a.day) || a.model.localeCompare(b.model),
  );
  return {
    rows,
    today: spend(rows.filter((row) => row.day === day)),
    month: spend(rows),
    cache: Object.entries(ledger.cache)
      .filter(([date]) => date.startsWith(month))
      .reduce(
        (sum, [, entry]) => ({
          hits: sum.hits + entry.hits,
          savedUsd: sum.savedUsd + entry.savedUsd,
        }),
        { hits: 0, savedUsd: 0 },
      ),
  };
}

export function exceededLimit(
  limits: Settings['limits'],
  summary: Pick<ReturnType<typeof usageSummary>, 'today' | 'month'>,
): LimitWarning | undefined {
  const over = (usd: number, limit?: number) =>
    limit !== undefined && usd - limit > Number.EPSILON * Math.max(1, usd);
  if (
    limits.monthlyUsd !== undefined &&
    over(summary.month.usd, limits.monthlyUsd)
  )
    return { period: 'monthly', usd: limits.monthlyUsd };
  if (limits.dailyUsd !== undefined && over(summary.today.usd, limits.dailyUsd))
    return { period: 'daily', usd: limits.dailyUsd };
}

export function limitApplies(profile: ProviderProfile) {
  const price = modelPrice(profile);
  return (
    !['codex', 'ollama'].includes(profile.preset) &&
    (!price || price.inputPer1M > 0 || price.outputPer1M > 0)
  );
}

export function pruneUsage(ledger: UsageLedger, now = new Date()) {
  const yearAgo = new Date(now);
  yearAgo.setFullYear(yearAgo.getFullYear() - 1);
  const cutoff = localDay(yearAgo);
  for (const [key, row] of Object.entries(ledger.rows))
    if (row.day < cutoff) delete ledger.rows[key];
  for (const day of Object.keys(ledger.cache))
    if (day < cutoff) delete ledger.cache[day];
}

export function usageCsv(rows: UsageRow[]) {
  const cell = (value: string | number | boolean | null) => {
    if (value === null) return '';
    if (typeof value !== 'string') return String(value);
    const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value)
      ? "'" + value
      : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return (
    [
      'day,provider,model,billing,input_tokens,output_tokens,cost_usd,requests,estimated,partial_cost',
      ...rows.map((row) =>
        [
          row.day,
          row.provider,
          row.model,
          row.billing,
          row.inputTokens,
          row.outputTokens,
          row.costUsd,
          row.requests,
          row.estimated,
          Boolean(row.unknownTokens && row.costUsd !== null),
        ]
          .map(cell)
          .join(','),
      ),
    ].join('\r\n') + '\r\n'
  );
}
