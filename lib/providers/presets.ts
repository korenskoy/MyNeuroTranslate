import type { Preset, ProviderProfile } from '../settings/types';

type PresetInfo = {
  label: string;
  kind: ProviderProfile['kind'];
  baseUrl?: string;
  key?: 'required' | 'optional';
  reasoning?: boolean;
};
export const presets: Partial<Record<Preset, PresetInfo>> = {
  anthropic: {
    label: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    key: 'required',
  },
  openai: {
    label: 'OpenAI',
    kind: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    key: 'required',
    reasoning: true,
  },
  gemini: {
    label: 'Google Gemini',
    kind: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    key: 'required',
  },
  openrouter: {
    label: 'OpenRouter',
    kind: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    key: 'required',
    reasoning: true,
  },
  ollama: {
    label: 'Ollama',
    kind: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
  },
  custom: {
    label: 'OpenAI-compatible',
    kind: 'openai-compatible',
    key: 'optional',
    reasoning: true,
  },
  codex: { label: 'Codex', kind: 'local' },
  opencode: { label: 'OpenCode', kind: 'local' },
  ...(import.meta.env.COMMAND === 'serve' || import.meta.env.MODE === 'e2e'
    ? { mock: { label: 'Mock', kind: 'mock' } }
    : {}),
};

export function apiUrl(value: string | undefined): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      return url;
  } catch {
    return;
  }
}
