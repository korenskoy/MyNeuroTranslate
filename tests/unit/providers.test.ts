// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { anthropicProvider } from '../../lib/providers/anthropic';
import { normalizeError } from '../../lib/providers/errors';
import { mockProvider } from '../../lib/providers/mock';
import {
  isChatModel,
  openAICompatibleProvider,
} from '../../lib/providers/openai-compatible';
import type { TranslationProvider } from '../../lib/providers/types';
import type { ProviderProfile } from '../../lib/settings/types';
import { anthropicCost, openRouterPrice } from '../../lib/usage/prices';

const request = {
  system: 'Translate into Spanish.',
  user: 'Hello, world.',
  maxTokens: 64_000,
};
const profile: ProviderProfile = {
  id: 'p1',
  name: 'Fixture',
  kind: 'anthropic',
  preset: 'anthropic',
  model: 'claude-opus-5-5',
  params: {},
};
const openai: ProviderProfile = {
  ...profile,
  kind: 'openai-compatible',
  preset: 'openai',
  model: 'fixture-chat',
};
const fixture = (name: string) =>
  new Response(readFileSync('tests/fixtures/sse/' + name + '.sse'), {
    headers: { 'content-type': 'text/event-stream' },
  });
const collect = (provider: TranslationProvider, input = request) =>
  Array.fromAsync(provider.stream(input, new AbortController().signal));

function anthropicFixture(
  name: string,
  model = profile.model,
  supportsEffort = true,
) {
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (String(url).includes('/models/')) {
      return Response.json({
        id: model,
        max_tokens: 20_000,
        capabilities: {
          effort: {
            supported: supportsEffort,
            low: { supported: supportsEffort },
          },
        },
      });
    }
    return fixture(name);
  });
  return {
    provider: anthropicProvider({ ...profile, model }, 'fixture-key', fetcher),
    fetcher,
  };
}

describe('Anthropic SDK stream', () => {
  it('marks only system blocks of at least 512 estimated tokens as ephemeral', async () => {
    const { provider, fetcher } = anthropicFixture('anthropic-fallback');
    await collect(provider, { ...request, system: 'word'.repeat(511) });
    const longSystem = 'word'.repeat(512);
    await collect(provider, { ...request, system: longSystem });
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)).system).toBe(
      'word'.repeat(511),
    );
    expect(JSON.parse(String(fetcher.mock.calls[2]?.[1]?.body)).system).toEqual(
      [
        {
          type: 'text',
          text: longSystem,
          cache_control: { type: 'ephemeral' },
        },
      ],
    );
  });
  it('preserves text across fallback and sums usage by model', async () => {
    const { provider, fetcher } = anthropicFixture('anthropic-fallback');
    const result = await collect(provider);
    expect(result).toEqual([
      { type: 'text', text: 'Hola' },
      { type: 'text', text: ', mundo.' },
      {
        type: 'done',
        stopReason: 'end_turn',
        usage: expect.objectContaining({
          inputTokens: 220,
          outputTokens: 42,
          costUsd: expect.closeTo(0.00199, 9),
          iterations: [
            expect.objectContaining({ model: 'claude-opus-5-5' }),
            expect.objectContaining({ model: 'claude-opus-4-8' }),
          ],
        }),
      },
    ]);
    const options = fetcher.mock.calls[1]?.[1];
    expect(new Headers(options?.headers).get('anthropic-beta')).toContain(
      'server-side-fallback-2026-07-01',
    );
    expect(
      new Headers(options?.headers).get(
        'anthropic-dangerous-direct-browser-access',
      ),
    ).toBe('true');
    expect(new Headers(options?.headers).has('x-stainless-arch')).toBe(false);
    expect(JSON.parse(String(options?.body))).toEqual({
      system: request.system,
      model: profile.model,
      max_tokens: 20_000,
      messages: [{ role: 'user', content: request.user }],
      stream: true,
      fallbacks: 'default',
      output_config: { effort: 'low' },
    });
    await collect(provider);
    expect(
      fetcher.mock.calls.filter(([url]) => String(url).includes('/models/')),
    ).toHaveLength(1);
  });

  it('keeps unsupported effort and fallback out of a refusal request', async () => {
    const { provider, fetcher } = anthropicFixture(
      'anthropic-refusal',
      'claude-haiku-5-5',
      false,
    );
    await expect(collect(provider)).rejects.toMatchObject({ code: 'refusal' });
    const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(body).not.toHaveProperty('output_config');
    expect(body).not.toHaveProperty('fallbacks');
  });

  it('rejects a stream without message_stop', async () => {
    await expect(
      collect(anthropicFixture('anthropic-interrupted').provider),
    ).rejects.toMatchObject({ code: 'server' });
  });

  it('returns Models API capabilities and the Haiku price threshold', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        data: [
          {
            id: 'claude-haiku-5-5',
            display_name: 'Haiku',
            capabilities: {
              effort: {
                supported: true,
                low: { supported: true },
                max: { supported: false },
              },
            },
          },
        ],
        has_more: false,
      }),
    );
    const models = await anthropicProvider(
      profile,
      'fixture-key',
      fetcher,
    ).listModels();
    expect(models).toEqual([
      {
        id: 'claude-haiku-5-5',
        name: 'Haiku',
        efforts: ['low'],
        price: {
          inputPer1M: 0.1,
          outputPer1M: 0.5,
          longContext: {
            overTokens: 100_000,
            inputPer1M: 0.5,
            outputPer1M: 2.5,
          },
        },
      },
    ]);
  });
});

describe('OpenAI-compatible SDK stream', () => {
  it('streams choices and usage, retries once without an unsupported parameter and remembers it', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () =>
        Response.json(
          {
            error: {
              code: 'unsupported_parameter',
              param: 'temperature',
              message: 'Unsupported parameter',
            },
          },
          { status: 400 },
        ),
      )
      .mockImplementation(async () => fixture('openai-text'));
    const configured = {
      ...openai,
      params: { temperature: 0.3, reasoningEffort: 'low' as const },
    };
    const rejected = new Set<never>();
    const result = await collect(
      openAICompatibleProvider(configured, 'fixture-key', rejected, fetcher),
    );
    expect(result).toEqual([
      { type: 'text', text: 'Hola' },
      { type: 'text', text: ', mundo.' },
      {
        type: 'done',
        stopReason: 'stop',
        usage: {
          model: 'fixture-chat',
          inputTokens: 100,
          outputTokens: 20,
          cacheReadInputTokens: 5,
        },
      },
    ]);
    await collect(
      openAICompatibleProvider(configured, 'fixture-key', rejected, fetcher),
    );
    const bodies = fetcher.mock.calls.map(([, options]) =>
      JSON.parse(String(options?.body)),
    );
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toMatchObject({
      temperature: 0.3,
      reasoning_effort: 'low',
      max_completion_tokens: 64_000,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(bodies[1]).not.toHaveProperty('temperature');
    expect(bodies[1]).not.toHaveProperty('max_tokens');
    expect(bodies[2]).toEqual(bodies[1]);
  });

  it.each([
    ['openai-refusal', 'refusal'],
    ['openai-interrupted', 'server'],
  ])('normalizes %s', async (name, code) => {
    const provider = openAICompatibleProvider(
      openai,
      'fixture-key',
      undefined,
      async () => fixture(name),
    );
    await expect(collect(provider)).rejects.toMatchObject({ code });
  });

  it('filters model lists, reads OpenRouter pricing and uses max_tokens for compatible services', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/models')
        ? Response.json({
            data: [
              { id: 'openai/text-embedding-3-small' },
              {
                id: 'qwen/chat-1',
                pricing: { prompt: '0.0000005', completion: '0.000001' },
              },
            ],
          })
        : fixture('openai-text'),
    );
    const provider = openAICompatibleProvider(
      { ...openai, preset: 'openrouter' },
      'fixture-key',
      undefined,
      fetcher,
    );
    expect(await provider.listModels()).toEqual([
      { id: 'qwen/chat-1', price: { inputPer1M: 0.5, outputPer1M: 1 } },
    ]);
    await collect(provider);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({
      max_tokens: 64_000,
    });
  });
});

it.each([
  'embed-english',
  'text-embedding-3-small',
  'tts-1',
  'whisper-1',
  'gpt-4o-transcribe',
  'dall-e-3',
  'gpt-image-1',
  'imagen-4.0',
  'omni-moderation-latest',
])('filters non-chat model %s', (name) => {
  expect(isChatModel(name)).toBe(false);
  expect(isChatModel('gpt-4o-mini')).toBe(true);
});

it.each([
  [{ status: 401 }, 'auth'],
  [{ status: 403 }, 'auth'],
  [{ status: 429 }, 'rate_limit'],
  [{ status: 429, code: 'insufficient_quota' }, 'quota'],
  [{ status: 402 }, 'quota'],
  [{ status: 503 }, 'server'],
  [{ status: 400, code: 'context_length_exceeded' }, 'too_long'],
  [new TypeError('Failed to fetch'), 'network'],
  [new DOMException('Cancelled', 'AbortError'), 'aborted'],
])('normalizes provider error %o', (error, code) => {
  expect(normalizeError(error).code).toBe(code);
});

it('identifies Ollama origin errors and only uses supplied prices', () => {
  expect(
    normalizeError({ status: 403 }, undefined, { ollama: true }),
  ).toMatchObject({
    code: 'network',
    message: 'ollama_origins',
  });
  expect(openRouterPrice({ prompt: '', completion: '1' })).toBeUndefined();
  expect(
    anthropicCost('unknown', { inputTokens: 5, outputTokens: 1 }),
  ).toBeUndefined();
  expect(
    anthropicCost('claude-haiku-5-5', {
      inputTokens: 100_000,
      outputTokens: 0,
    }),
  ).toBeCloseTo(0.01);
  expect(
    anthropicCost('claude-haiku-5-5', {
      inputTokens: 100_001,
      outputTokens: 0,
    }),
  ).toBeCloseTo(0.0500005);
});

it('preserves mock markup and propagates an abort during the delay', async () => {
  const provider = mockProvider('mock-translate', {
    initialDelay: 0,
    chunkDelay: 1,
  });
  const input = '<s id="1">Read <g1>the docs</g1> <x2/>.</s>';
  const events = await Array.fromAsync(
    provider.stream({ ...request, user: input }, new AbortController().signal),
  );
  expect(
    events
      .flatMap((event) => (event.type === 'text' ? [event.text] : []))
      .join(''),
  ).toBe('<s id="1">daeR <g1>eht scod</g1> <x2/>.</s>');
  const controller = new AbortController();
  const delayed = Array.fromAsync(
    mockProvider('mock-translate').stream(request, controller.signal),
  );
  controller.abort();
  await expect(delayed).rejects.toMatchObject({ name: 'AbortError' });
});
