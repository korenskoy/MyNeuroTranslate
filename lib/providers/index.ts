import { storage } from 'wxt/utils/storage';
import { withSettingsLock } from '../settings';
import type { ProviderProfile } from '../settings/types';
import { anthropicProvider } from './anthropic';
import { ProviderError } from './errors';
import { localProvider } from './local';
import { mockProvider } from './mock';
import {
  openAICompatibleProvider,
  type OptionalParameter,
} from './openai-compatible';
import { apiUrl, presets } from './presets';
import type { TranslationProvider } from './types';

const compatibilityItem = storage.defineItem<
  Record<string, OptionalParameter[]>
>('session:provider-compatibility', { fallback: {} });

export async function createProvider(
  profile: ProviderProfile,
  apiKey: string,
): Promise<TranslationProvider> {
  const preset = presets[profile.preset];
  if (!preset || preset.kind !== profile.kind)
    throw new ProviderError('bad_output');
  if (profile.kind === 'local') return localProvider(profile);
  if (import.meta.env.COMMAND === 'serve' || import.meta.env.MODE === 'e2e') {
    if (profile.preset === 'mock') {
      return mockProvider(profile.model);
    }
  }
  const url = apiUrl(profile.baseUrl || preset.baseUrl);
  if (!url) throw new ProviderError('network');
  if (
    apiKey &&
    url.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  )
    throw new ProviderError('network', 'https_required');
  const configured = { ...profile, baseUrl: url.href };
  if (profile.kind === 'anthropic')
    return anthropicProvider(configured, apiKey);
  const profileKey = JSON.stringify([
    profile.id,
    profile.preset,
    url.href,
    profile.model,
  ]);
  const known = await compatibilityItem
    .getValue()
    .catch(() => ({}) as Record<string, OptionalParameter[]>);
  return openAICompatibleProvider(
    configured,
    apiKey,
    new Set(known[profileKey]),
    undefined,
    (parameter) =>
      withSettingsLock(async () => {
        const current = await compatibilityItem.getValue();
        const parameters = new Set(current[profileKey]);
        parameters.add(parameter);
        await compatibilityItem.setValue({
          ...current,
          [profileKey]: [...parameters],
        });
      }).catch(() => {}),
  );
}
