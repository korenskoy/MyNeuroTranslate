import type { ProviderFailure } from '../providers/errors.ts';
import type { ModelInfo, Usage } from '../providers/types.ts';

export const nativeHost = 'com.myneurotranslate.bridge';
export const engineNames = ['codex', 'opencode'] as const;
export type EngineName = (typeof engineNames)[number];
export type EngineInfo = {
  found: boolean;
  authorized: boolean;
  version?: string;
  models: ModelInfo[];
  error?: ProviderFailure['code'];
};
export type Hello = {
  type: 'hello';
  id: string;
  version: string;
  engines: Partial<Record<EngineName, EngineInfo>>;
};
export type NativeTranslation = {
  type: 'translate';
  id: string;
  engine: EngineName;
  model: string;
  effort?: string;
  system: string;
  user: string;
};
export type NativeRequest =
  | { type: 'hello'; id: string; engine?: EngineName }
  | { type: 'cancel'; id: string }
  | NativeTranslation;
export type NativeResponse =
  | Hello
  | { type: 'model'; id: string; engine: EngineName; model: ModelInfo }
  | { type: 'delta'; id: string; text: string }
  | { type: 'done'; id: string; usage?: Usage }
  | ({ type: 'error'; id: string } & ProviderFailure);

export function isEngine(value: unknown): value is EngineName {
  return engineNames.some((engine) => value === engine);
}

export function isNativeRequest(value: unknown): value is NativeRequest {
  if (!value || typeof value !== 'object') return false;
  const frame = value as Record<string, unknown>;
  if (typeof frame.id !== 'string' || !frame.id || frame.id.length > 128)
    return false;
  if (frame.type === 'hello')
    return frame.engine === undefined || isEngine(frame.engine);
  if (frame.type === 'cancel') return true;
  return (
    frame.type === 'translate' &&
    isEngine(frame.engine) &&
    typeof frame.model === 'string' &&
    !!frame.model &&
    frame.model.length <= 512 &&
    (frame.effort === undefined ||
      (typeof frame.effort === 'string' && frame.effort.length <= 128)) &&
    typeof frame.system === 'string' &&
    frame.system.length <= 16_384 &&
    typeof frame.user === 'string'
  );
}
