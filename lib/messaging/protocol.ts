import { browser, type Browser } from 'wxt/browser';
import {
  errorCodes,
  type ErrorCode,
  type ProviderFailure,
} from '../providers/errors';
import type { ModelInfo, Usage } from '../providers/types';
import type { ProviderProfile, Settings } from '../settings/types';
import type { Hello } from './native';
import type { LimitWarning, Spend } from '../usage/accounting';

export const textPortName = 'text-translate';
export const pagePortName = 'page-session';

export type TextRequest = {
  type: 'translate';
  text: string;
  target: string;
  confirmed?: boolean;
};
export type TextResponse =
  | { type: 'delta'; text: string }
  | { type: 'done'; usage?: Usage }
  | { type: 'limit'; warning: LimitWarning }
  | ({ type: 'error' } & ProviderFailure);

export type PageContext = {
  site?: string;
  title?: string;
  description?: string;
  lang?: string;
};
export type PageSegment = { id: string; src: string; hash: string };
export type PageStatus =
  'original' | 'detecting' | 'sameLanguage' | 'translating' | 'done' | 'error';
export type DisplayMode = Settings['display']['mode'];
export const displayModes = ['bilingual', 'replace'] as const;
export type PageState = {
  status: PageStatus;
  target?: string;
  mode?: DisplayMode;
  total?: number;
  translated?: number;
  error?: ErrorCode;
};
export type PageControls = {
  available: boolean;
  configured: boolean;
  origin?: string;
  mode: DisplayMode;
  state: PageState;
  warning?: LimitWarning;
};
export type PageCommand = { tabId: number } & (
  | { type: 'getTabState' }
  | { type: 'restoreTab' }
  | { type: 'translateTab'; force?: boolean; confirmed?: boolean }
  | { type: 'setTabMode'; mode: DisplayMode }
);
export type ContentCommand =
  | {
      type: 'start';
      target: string;
      mode: DisplayMode;
      style: Settings['display']['style'];
      indicator: boolean;
      force?: boolean;
      warning?: LimitWarning;
      autoKnownLangs?: string[];
    }
  | { type: 'restore' | 'getState' }
  | { type: 'setMode'; mode: DisplayMode };

export type PageRequest =
  | {
      type: 'translate';
      segments: PageSegment[];
      context: PageContext;
      target: string;
      force?: boolean;
    }
  | { type: 'cancel'; ids: string[] }
  | { type: 'state'; state: PageState }
  | { type: 'ping' };
export type PageResponse =
  | {
      type: 'segment';
      id: string;
      dst: string;
      cached: boolean;
      plain?: boolean;
    }
  | { type: 'segmentError'; id: string; code: ErrorCode; retryable: boolean }
  | ({ type: 'fatal' } & ProviderFailure)
  | { type: 'settled'; ids: string[] }
  | { type: 'usage'; spend: Spend };

type RuntimeResults = {
  bridgeStatus: { bridge: Hello };
  testProfile: { latencyMs: number };
  listModels: { models: ModelInfo[] };
};
export type RuntimeRequest = {
  type: keyof RuntimeResults;
  profile: ProviderProfile;
  apiKey: string;
};
type RuntimeResult<T> =
  { ok: true; value: T } | { ok: false; error: ProviderFailure };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

export function isPageCommand(value: unknown): value is PageCommand {
  return (
    record(value) &&
    typeof value.tabId === 'number' &&
    Number.isInteger(value.tabId) &&
    (value.type === 'getTabState' ||
      (value.type === 'translateTab' &&
        (value.confirmed === undefined ||
          typeof value.confirmed === 'boolean') &&
        (value.force === undefined || typeof value.force === 'boolean')) ||
      value.type === 'restoreTab' ||
      (value.type === 'setTabMode' &&
        displayModes.some((mode) => mode === value.mode)))
  );
}

export function sendPageCommand(request: PageCommand): Promise<PageControls> {
  return browser.runtime.sendMessage(request);
}

export function isPageRequest(value: unknown): value is PageRequest {
  if (!record(value)) return false;
  const validId = (id: unknown) =>
    typeof id === 'string' && /^\d{1,12}$/.test(id);
  if (value.type === 'ping') return true;
  if (value.type === 'cancel')
    return Array.isArray(value.ids) && value.ids.every(validId);
  if (value.type === 'state') {
    const state = value.state;
    return (
      record(state) &&
      [
        'original',
        'detecting',
        'sameLanguage',
        'translating',
        'done',
        'error',
      ].some((status) => status === state.status) &&
      (state.target === undefined ||
        (typeof state.target === 'string' && state.target.length <= 64)) &&
      (state.mode === undefined ||
        displayModes.some((mode) => mode === state.mode)) &&
      (state.translated === undefined ||
        Number.isSafeInteger(state.translated)) &&
      (state.total === undefined || Number.isSafeInteger(state.total)) &&
      (state.error === undefined ||
        errorCodes.some((code) => code === state.error))
    );
  }
  return (
    value.type === 'translate' &&
    (value.force === undefined || typeof value.force === 'boolean') &&
    typeof value.target === 'string' &&
    value.target.length <= 64 &&
    record(value.context) &&
    Object.values(value.context).every(
      (text) => typeof text === 'string' && text.length <= 2000,
    ) &&
    Array.isArray(value.segments) &&
    value.segments.every(
      (segment: unknown) =>
        record(segment) &&
        validId(segment.id) &&
        typeof segment.src === 'string' &&
        typeof segment.hash === 'string',
    )
  );
}

export function isTextRequest(value: unknown): value is TextRequest {
  return (
    record(value) &&
    value.type === 'translate' &&
    (value.confirmed === undefined || typeof value.confirmed === 'boolean') &&
    typeof value.text === 'string' &&
    typeof value.target === 'string'
  );
}

function isTextResponse(value: unknown): value is TextResponse {
  if (!record(value)) return false;
  if (value.type === 'delta') return typeof value.text === 'string';
  if (value.type === 'limit')
    return (
      record(value.warning) &&
      ['daily', 'monthly'].some(
        (period) =>
          period === (value.warning as Record<string, unknown>).period,
      ) &&
      typeof value.warning.usd === 'number'
    );
  if (value.type === 'error')
    return (
      typeof value.message === 'string' &&
      errorCodes.some((code) => code === value.code)
    );
  return value.type === 'done';
}

export function isRuntimeRequest(value: unknown): value is RuntimeRequest {
  if (
    !record(value) ||
    (value.type !== 'testProfile' &&
      value.type !== 'listModels' &&
      value.type !== 'bridgeStatus') ||
    typeof value.apiKey !== 'string'
  )
    return false;
  const profile = value.profile;
  return (
    record(profile) &&
    typeof profile.id === 'string' &&
    typeof profile.name === 'string' &&
    typeof profile.kind === 'string' &&
    typeof profile.preset === 'string' &&
    typeof profile.model === 'string' &&
    (profile.baseUrl === undefined || typeof profile.baseUrl === 'string') &&
    record(profile.params)
  );
}

export function sendRuntime<T extends keyof RuntimeResults>(
  request: RuntimeRequest & { type: T },
): Promise<RuntimeResult<RuntimeResults[T]>> {
  return browser.runtime.sendMessage(request);
}

export function sendTextResponse(
  port: Browser.runtime.Port,
  response: TextResponse,
) {
  port.postMessage(response);
}

export function openTextPort(
  request: TextRequest,
  receive: (response: TextResponse) => void,
  disconnect: () => void,
) {
  const port = browser.runtime.connect({ name: textPortName });
  port.onMessage.addListener((message) => {
    if (isTextResponse(message)) receive(message);
  });
  port.onDisconnect.addListener(disconnect);
  port.postMessage(request);
  return () => {
    port.onDisconnect.removeListener(disconnect);
    port.disconnect();
  };
}
