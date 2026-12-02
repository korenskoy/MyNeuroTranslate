export const anthropicEfforts = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export const reasoningEfforts = [
  'none',
  'minimal',
  ...anthropicEfforts,
] as const;
export type Effort = (typeof anthropicEfforts)[number];
export type ReasoningEffort = (typeof reasoningEfforts)[number];

export type Preset =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'openrouter'
  | 'ollama'
  | 'custom'
  | 'codex'
  | 'opencode'
  | 'mock';
export type Price = {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M?: number;
  longContext?: Price & { overTokens: number };
};

export type ProviderProfile = {
  id: string;
  name: string;
  kind: 'anthropic' | 'openai-compatible' | 'local' | 'mock';
  preset: Preset;
  baseUrl?: string;
  model: string;
  params: {
    effort?: Effort;
    reasoningEffort?: ReasoningEffort;
    localEffort?: string;
    temperature?: number;
    maxConcurrency?: number;
  };
  price?: Price;
};

export type Settings = {
  version: 1;
  targetLang: string;
  secondLang: string;
  pageProfileId: string;
  popupProfileId: string;
  profiles: ProviderProfile[];
  display: {
    mode: 'bilingual' | 'replace';
    style: 'muted' | 'border' | 'plain';
    indicator: boolean;
  };
  auto: { allForeign: boolean; knownLangs: string[] };
  siteRules: Record<string, 'always' | 'never'>;
  autoAccess: { globalRevoked: boolean; revokedSites: Record<string, true> };
  limits: { dailyUsd?: number; monthlyUsd?: number };
  cache: { enabled: boolean; maxMb: number; ttlDays: number };
};

export type Secrets = Record<string, string>;
export type GlossaryEntry = {
  id: string;
  term: string;
  translation?: string;
  targetLang?: string;
  caseSensitive: boolean;
};
