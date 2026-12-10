import { storage } from 'wxt/utils/storage';
import { errorCodes, type ProviderError } from './providers/errors';
import { presets } from './providers/presets';
import type { Preset } from './settings/types';

const maxEntries = 100;
const maxBytes = 16 * 1024;
const details = [
  'bridge_disconnected',
  'bridge_error',
  'stream_interrupted',
  'native_permission',
  'https_required',
  'ollama_origins',
] as const;

type Entry = {
  time: string;
  operation: 'page' | 'text' | 'testProfile' | 'listModels' | 'bridgeStatus';
  provider?: Preset;
  code: ProviderError['code'];
  detail?: (typeof details)[number];
  httpStatus?: number;
};

export const diagnosticsItem = storage.defineItem<Entry[]>(
  'local:diagnostics',
  {
    fallback: [],
  },
);

export function recordDiagnostic(
  operation: Entry['operation'],
  provider: Preset | undefined,
  failure: ProviderError,
  privateWindow: boolean,
) {
  if (privateWindow || failure.code === 'aborted') return Promise.resolve();

  const httpStatus = failure.httpStatus;
  const entry: Entry = {
    time: new Date().toISOString(),
    operation,
    provider:
      provider && Object.hasOwn(presets, provider) ? provider : undefined,
    code: errorCodes.includes(failure.code) ? failure.code : 'server',
    detail: details.find((detail) => detail === failure.message),
    httpStatus:
      httpStatus &&
      Number.isInteger(httpStatus) &&
      httpStatus >= 100 &&
      httpStatus <= 599
        ? httpStatus
        : undefined,
  };

  return navigator.locks
    .request('myneurotranslate-diagnostics', async () => {
      const stored = await diagnosticsItem.getValue();
      const next = [...stored.slice(1 - maxEntries), entry];
      const encoder = new TextEncoder();

      while (encoder.encode(JSON.stringify(next)).length > maxBytes)
        next.shift();

      await diagnosticsItem.setValue(next);
    })
    .catch(() => {});
}

export function clearDiagnostics() {
  return navigator.locks.request('myneurotranslate-diagnostics', () =>
    diagnosticsItem.removeValue(),
  );
}
