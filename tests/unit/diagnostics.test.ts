import { afterEach, expect, it, vi } from 'vitest';
import {
  clearDiagnostics,
  diagnosticsItem,
  recordDiagnostic,
} from '../../lib/diagnostics';
import { normalizeError, ProviderError } from '../../lib/providers/errors';

afterEach(() => vi.unstubAllGlobals());

it('keeps only bounded, allowlisted diagnostics and removes them on request', async () => {
  vi.stubGlobal('navigator', {
    locks: { request: (_name: string, run: () => unknown) => run() },
  });
  await clearDiagnostics();
  const first = normalizeError({
    status: 503,
    message: 'do not log this URL or key',
  });
  await recordDiagnostic('text', 'openai', first, false);
  await recordDiagnostic('text', 'openai', new ProviderError('server'), true);
  await recordDiagnostic(
    'page',
    'opencode',
    new ProviderError('aborted'),
    false,
  );

  expect(JSON.parse(JSON.stringify(await diagnosticsItem.getValue()))).toEqual([
    {
      time: expect.any(String),
      operation: 'text',
      provider: 'openai',
      code: 'server',
      httpStatus: 503,
    },
  ]);

  const failure = new ProviderError('bridge_missing', 'bridge_disconnected');
  failure.httpStatus = 503;

  for (let i = 0; i < 120; i++)
    await recordDiagnostic('bridgeStatus', 'opencode', failure, false);

  const entries = await diagnosticsItem.getValue();
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.length).toBeLessThanOrEqual(100);
  expect(
    new TextEncoder().encode(JSON.stringify(entries)).byteLength,
  ).toBeLessThanOrEqual(16 * 1024);
  expect(entries.every(({ detail }) => detail === 'bridge_disconnected')).toBe(
    true,
  );

  await clearDiagnostics();
  expect(await diagnosticsItem.getValue()).toEqual([]);
});
