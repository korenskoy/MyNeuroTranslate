import type { Price, ProviderProfile } from '../settings/types';
import type { Usage } from '../providers/types';

// Standard text rates in USD per 1M tokens, checked 2026-11-28.
// Anthropic: https://platform.claude.com/docs/en/about-claude/pricing
// OpenAI: https://developers.openai.com/api/docs/pricing
// Gemini: https://ai.google.dev/gemini-api/docs/pricing
const anthropicPrices: Record<string, readonly [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-sonnet-4-6': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
};

export const zeroPrice: Price = { inputPer1M: 0, outputPer1M: 0 };

const standardPrices: Record<
  string,
  Record<string, [number, number, number]>
> = {
  openai: {
    'gpt-5.4-mini': [0.75, 4.5, 0.075],
    'gpt-5.4-nano': [0.2, 1.25, 0.02],
    'gpt-5-nano': [0.05, 0.4, 0.005],
  },
  gemini: {
    'gemini-2.5-flash': [0.3, 2.5, 0.03],
    'gemini-2.5-flash-lite': [0.1, 0.4, 0.01],
  },
};

export function modelPrice(
  profile: ProviderProfile,
  model = profile.model,
): Price | undefined {
  if (profile.preset === 'anthropic') return anthropicPrice(model);
  if (profile.preset === 'ollama') return zeroPrice;
  if (profile.preset === 'opencode' && model.endsWith('-free'))
    return zeroPrice;
  if (
    profile.preset === 'openrouter' &&
    (model.endsWith(':free') || model === 'openrouter/free')
  )
    return zeroPrice;
  if (profile.price && (profile.preset === 'custom' || model === profile.model))
    return profile.price;
  if (profile.preset === 'mock') return zeroPrice;
  const rates =
    standardPrices[profile.preset]?.[model.replace(/-\d{4}-\d{2}-\d{2}$/, '')];
  if (rates)
    return {
      inputPer1M: rates[0],
      outputPer1M: rates[1],
      cachedInputPer1M: rates[2],
    };
}

export function anthropicPrice(id: string): Price | undefined {
  const model = id.replace(/-\d{8}$/, '');
  const rates = anthropicPrices[model];
  if (!rates) return;
  return {
    inputPer1M: rates[0],
    outputPer1M: rates[1],
    ...(model === 'claude-haiku-5-5' && {
      longContext: { overTokens: 100_000, inputPer1M: 0.5, outputPer1M: 2.5 },
    }),
  };
}

export function anthropicCost(model: string, usage: Usage): number | undefined {
  const price = anthropicPrice(model);
  if (!price) return;
  const read = usage.cacheReadInputTokens ?? 0;
  const write = usage.cacheCreationInputTokens ?? 0;
  const family = model.replace(/-\d{8}$/, '');
  const readMultiplier = /^claude-fable-5-[12]$/.test(family)
    ? 0.025
    : /^claude-(opus|sonnet)-5-5$/.test(family)
      ? 0.05
      : 0.1;
  const tier =
    price.longContext &&
    usage.inputTokens + read + write > price.longContext.overTokens
      ? price.longContext
      : price;
  return (
    ((usage.inputTokens + readMultiplier * read + 1.25 * write) *
      tier.inputPer1M +
      usage.outputTokens * tier.outputPer1M) /
    1_000_000
  );
}

export function openRouterPrice(pricing: unknown): Price | undefined {
  if (
    !pricing ||
    typeof pricing !== 'object' ||
    !('prompt' in pricing) ||
    !('completion' in pricing)
  )
    return;
  const { prompt, completion } = pricing;
  const parse = (value: unknown) =>
    typeof value === 'number' || (typeof value === 'string' && value.trim())
      ? Number(value)
      : NaN;
  const inputPer1M = parse(prompt) * 1_000_000;
  const outputPer1M = parse(completion) * 1_000_000;
  if (
    [inputPer1M, outputPer1M].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  )
    return { inputPer1M, outputPer1M };
}
