import { browser, type Browser } from 'wxt/browser';
import {
  isEngine,
  nativeHost,
  type EngineName,
  type Hello,
  type NativeRequest,
  type NativeResponse,
} from '../messaging/native';
import type { ProviderProfile } from '../settings/types';
import { errorCodes, ProviderError } from './errors';
import {
  providerTest,
  type ModelInfo,
  type TranslationProvider,
} from './types';

type BridgePort = {
  port: Browser.runtime.Port;
  pending: Map<string, (frame: NativeResponse) => void>;
  idle?: ReturnType<typeof setTimeout>;
};
let connected: BridgePort | undefined;

function connect(): BridgePort {
  if (connected) return connected;
  let port: Browser.runtime.Port;
  try {
    port = browser.runtime.connectNative(nativeHost);
  } catch {
    throw new ProviderError('bridge_missing');
  }
  const bridge: BridgePort = { port, pending: new Map() };
  connected = bridge;
  port.onMessage.addListener((frame: NativeResponse) => {
    if (frame && typeof frame.id === 'string')
      bridge.pending.get(frame.id)?.(frame);
  });
  port.onDisconnect.addListener(() => {
    const message =
      browser.runtime.lastError?.message ??
      (port as Browser.runtime.Port & { error?: Error }).error?.message ??
      '';
    const code =
      /not found|no such native application|access.+(?:forbidden|denied)/i.test(
        message,
      )
        ? 'bridge_missing'
        : 'server';
    if (connected === bridge) connected = undefined;
    clearTimeout(bridge.idle);
    for (const [id, receive] of bridge.pending)
      receive({ type: 'error', id, code, message: 'bridge_disconnected' });
  });
  return bridge;
}

async function* exchange(request: NativeRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  if (
    !(await browser.permissions.contains({ permissions: ['nativeMessaging'] }))
  )
    throw new ProviderError('bridge_missing', 'native_permission');
  signal.throwIfAborted();
  const bridge = connect();
  const queue: NativeResponse[] = [];
  let ready = Promise.withResolvers<void>();
  clearTimeout(bridge.idle);
  bridge.pending.set(request.id, (frame) => {
    queue.push(frame);
    ready.resolve();
  });
  const wake = () => ready.resolve();
  signal.addEventListener('abort', wake, { once: true });
  let finished = false;
  try {
    bridge.port.postMessage(request);
    while (true) {
      signal.throwIfAborted();
      const frame = queue.shift();
      if (!frame) {
        await ready.promise;
        ready = Promise.withResolvers<void>();
        continue;
      }
      finished =
        frame.type === 'done' ||
        frame.type === 'hello' ||
        frame.type === 'error';
      if (frame.type === 'error') {
        const code = errorCodes.includes(frame.code) ? frame.code : 'server';
        const detail =
          frame.message === 'bridge_disconnected'
            ? 'bridge_disconnected'
            : code === 'server'
              ? 'bridge_error'
              : code;
        throw new ProviderError(code, detail);
      }
      yield frame;
      if (finished) return;
    }
  } finally {
    signal.removeEventListener('abort', wake);
    if (!finished && request.type === 'translate') {
      try {
        bridge.port.postMessage({ type: 'cancel', id: request.id });
      } catch {
        /* A disconnected port already cancels its child processes. */
      }
    }
    bridge.pending.delete(request.id);
    if (connected === bridge && !bridge.pending.size) {
      bridge.idle = setTimeout(() => {
        connected = undefined;
        bridge.port.disconnect();
      }, 30_000);
    }
  }
}

export async function bridgeStatus(
  engine: EngineName,
  signal: AbortSignal,
): Promise<Hello> {
  if (connected && !connected.pending.size) {
    const bridge = connected;
    connected = undefined;
    clearTimeout(bridge.idle);
    bridge.port.disconnect();
  }
  const models: ModelInfo[] = [];
  for await (const frame of exchange(
    { type: 'hello', id: crypto.randomUUID(), engine },
    signal,
  )) {
    if (frame.type === 'model' && frame.engine === engine)
      models.push(frame.model);
    if (frame.type === 'hello') {
      const info = frame.engines[engine];
      if (!info) throw new ProviderError('server');
      info.models.push(...models);
      return frame;
    }
  }
  throw new ProviderError('server');
}

export function localProvider(profile: ProviderProfile): TranslationProvider {
  const engine = profile.preset;
  if (!isEngine(engine)) throw new ProviderError('bad_output');
  const stream: TranslationProvider['stream'] = async function* (
    request,
    signal,
  ) {
    signal = AbortSignal.any([signal, AbortSignal.timeout(185_000)]);
    for await (const frame of exchange(
      {
        type: 'translate',
        id: crypto.randomUUID(),
        engine,
        model: profile.model,
        effort: profile.params.localEffort,
        system: request.system,
        user: request.user,
      },
      signal,
    )) {
      if (frame.type === 'delta' && typeof frame.text === 'string')
        yield { type: 'text', text: frame.text };
      if (frame.type === 'done') {
        yield { type: 'done', stopReason: 'completed', usage: frame.usage };
        return;
      }
    }
    throw new ProviderError('server');
  };
  return {
    stream,
    test: providerTest(stream),
    async listModels(signal = AbortSignal.timeout(30_000)) {
      return (await bridgeStatus(engine, signal)).engines[engine]?.models ?? [];
    },
  };
}
