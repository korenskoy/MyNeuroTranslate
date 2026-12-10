import type { Usage } from './types';

export const errorCodes = [
  'auth',
  'rate_limit',
  'quota',
  'server',
  'timeout',
  'network',
  'too_long',
  'refusal',
  'bad_output',
  'aborted',
  'bridge_missing',
  'engine_missing',
  'engine_auth',
  'engine_tool_call',
] as const;
export type ErrorCode = (typeof errorCodes)[number];
export type ProviderFailure = { code: ErrorCode; message: string };

export function needsProviderSettings({ code, message }: ProviderFailure) {
  return (
    [
      'auth',
      'quota',
      'bridge_missing',
      'engine_missing',
      'engine_auth',
    ].includes(code) ||
    ['ollama_origins', 'native_permission', 'https_required'].includes(message)
  );
}

export class ProviderError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterMs?: number;
  usage?: Usage;
  httpStatus?: number;

  constructor(code: ErrorCode, message: string = code, retryAfterMs?: number) {
    super(message);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export function normalizeError(
  error: unknown,
  signal?: AbortSignal,
  { ollama = false, connectionError = false } = {},
): ProviderError {
  if (
    signal?.aborted ||
    (error instanceof Error &&
      ['AbortError', 'APIUserAbortError'].includes(error.name))
  )
    return new ProviderError('aborted');
  if (error instanceof ProviderError) return error;

  const api = error as {
    status?: number;
    headers?: Headers;
    code?: string;
    type?: string;
    error?: { code?: string; type?: string; error?: { type?: string } };
  } | null;
  const status = api?.status;
  const code =
    api?.code ??
    api?.error?.code ??
    api?.error?.error?.type ??
    api?.error?.type ??
    api?.type;
  if (status === 403 && ollama)
    return new ProviderError('network', 'ollama_origins');
  if (
    status === 401 ||
    status === 403 ||
    code === 'authentication_error' ||
    code === 'permission_error'
  )
    return new ProviderError('auth');
  if (status === 402 || code === 'insufficient_quota')
    return new ProviderError('quota');
  if (status === 429 || code === 'rate_limit_error') {
    const header = api?.headers?.get('retry-after');
    const delay =
      header &&
      (Number.isFinite(Number(header))
        ? Number(header) * 1000
        : Date.parse(header) - Date.now());
    return new ProviderError(
      'rate_limit',
      'rate_limit',
      typeof delay === 'number' && Number.isFinite(delay)
        ? Math.max(0, delay)
        : undefined,
    );
  }
  if (
    status === 413 ||
    code === 'context_length_exceeded' ||
    code === 'prompt_too_long'
  )
    return new ProviderError('too_long');
  if (code === 'content_filter' || code === 'refusal')
    return new ProviderError('refusal');
  if (connectionError) return new ProviderError('network');
  if (error instanceof TypeError && status === undefined)
    return new ProviderError('network');
  const failure = new ProviderError('server');
  failure.httpStatus = status;
  return failure;
}
