import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo as AnthropicModel } from '@anthropic-ai/sdk/resources/models';
import { anthropicEfforts, type ProviderProfile } from '../settings/types';
import { anthropicCost, anthropicPrice } from '../usage/prices';
import { estimateTokens } from '../translate/tokens';
import { ProviderError, normalizeError } from './errors';
import { providerFetch } from './sdk-fetch';
import { providerTest, type TranslationProvider, type Usage } from './types';

const fallbackModels = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
]);
const modelCache = new Map<string, AnthropicModel>();
const injectedCaches = new WeakMap<typeof fetch, typeof modelCache>();

function efforts(model?: AnthropicModel) {
  const capabilities = model?.capabilities?.effort;
  return capabilities?.supported
    ? anthropicEfforts.filter((effort) => capabilities[effort]?.supported)
    : [];
}

type TokenCounts = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

function costedUsage(model: string, counts: TokenCounts) {
  const usage: Usage = {
    inputTokens: counts.input_tokens ?? 0,
    outputTokens: counts.output_tokens ?? 0,
    cacheReadInputTokens: counts.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: counts.cache_creation_input_tokens ?? 0,
  };
  return { ...usage, model, costUsd: anthropicCost(model, usage) };
}

export function anthropicProvider(
  profile: ProviderProfile,
  apiKey: string,
  fetcher?: typeof fetch,
): TranslationProvider {
  if (!apiKey) throw new ProviderError('auth');
  let cache = modelCache;
  if (fetcher) {
    cache = injectedCaches.get(fetcher) ?? new Map();
    injectedCaches.set(fetcher, cache);
  }
  const client = new Anthropic({
    apiKey,
    baseURL: profile.baseUrl,
    dangerouslyAllowBrowser: true,
    maxRetries: 2,
    fetch: providerFetch(fetcher),
  });

  const stream: TranslationProvider['stream'] = async function* (
    request,
    signal,
  ) {
    let receivedEvent = false;
    let messageStopped = false;
    try {
      const options = {
        signal,
        maxRetries: request.onActivity ? 0 : undefined,
      };
      const key = JSON.stringify([client.baseURL, profile.model]);
      let model = cache.get(key);
      if (!model) {
        model = await client.models.retrieve(profile.model, {}, options);
        cache.set(key, model);
      }
      const effort = profile.params.effort ?? 'low';
      const messages = [{ role: 'user' as const, content: request.user }];
      const params = {
        model: profile.model,
        max_tokens: Math.min(
          request.maxTokens,
          model.max_tokens ?? request.maxTokens,
        ),
        system:
          estimateTokens(request.system) >= 512
            ? [
                {
                  type: 'text' as const,
                  text: request.system,
                  cache_control: { type: 'ephemeral' as const },
                },
              ]
            : request.system,
        messages,
        ...(efforts(model).includes(effort) && { output_config: { effort } }),
      };
      const response = fallbackModels.has(profile.model)
        ? client.beta.messages.stream(
            {
              ...params,
              betas: ['server-side-fallback-2026-07-01'],
              fallbacks: 'default',
            },
            options,
          )
        : client.messages.stream(params, options);

      let hasText = false;
      const textBlocks = new Set<number>();
      for await (const event of response) {
        receivedEvent = true;
        request.onActivity?.();
        let text = '';
        if (
          event.type === 'content_block_start' &&
          event.content_block.type === 'text'
        ) {
          textBlocks.add(event.index);
          text = event.content_block.text;
        }
        if (
          event.type === 'content_block_delta' &&
          textBlocks.has(event.index) &&
          event.delta.type === 'text_delta'
        )
          text = event.delta.text;
        if (event.type === 'content_block_stop') textBlocks.delete(event.index);
        if (event.type === 'message_stop') messageStopped = true;
        if (text) {
          hasText ||= Boolean(text.trim());
          yield { type: 'text', text };
        }
      }
      if (!messageStopped)
        throw new ProviderError('server', 'stream_interrupted');
      const final = await response.finalMessage();
      if (!final.stop_reason) throw new ProviderError('server');

      const {
        inputTokens,
        outputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
        costUsd,
      } = costedUsage(final.model, final.usage);
      const entries =
        'iterations' in final.usage ? final.usage.iterations : null;
      const iterations = (entries ?? []).flatMap((entry) =>
        entry.type === 'message' || entry.type === 'fallback_message'
          ? [costedUsage(entry.model ?? final.model, entry)]
          : [],
      );
      const usage: Usage = iterations.length
        ? {
            inputTokens: iterations.reduce(
              (sum, item) => sum + item.inputTokens,
              0,
            ),
            outputTokens: iterations.reduce(
              (sum, item) => sum + item.outputTokens,
              0,
            ),
            cacheReadInputTokens: iterations.reduce(
              (sum, item) => sum + (item.cacheReadInputTokens ?? 0),
              0,
            ),
            cacheCreationInputTokens: iterations.reduce(
              (sum, item) => sum + (item.cacheCreationInputTokens ?? 0),
              0,
            ),
            iterations,
            costUsd: iterations.every((item) => item.costUsd !== undefined)
              ? iterations.reduce((sum, item) => sum + (item.costUsd ?? 0), 0)
              : undefined,
          }
        : {
            model: final.model,
            inputTokens,
            outputTokens,
            cacheReadInputTokens,
            cacheCreationInputTokens,
            costUsd,
          };
      const code =
        final.stop_reason === 'refusal'
          ? 'refusal'
          : final.stop_reason === 'max_tokens' ||
              final.stop_reason === 'model_context_window_exceeded'
            ? 'too_long'
            : !hasText
              ? 'bad_output'
              : undefined;
      if (code) {
        const error = new ProviderError(code);
        error.usage = usage;
        throw error;
      }
      yield { type: 'done', stopReason: final.stop_reason, usage };
    } catch (error) {
      const failure = normalizeError(error, signal, {
        connectionError: error instanceof Anthropic.APIConnectionError,
      });
      if (
        receivedEvent &&
        !messageStopped &&
        ['server', 'network'].includes(failure.code)
      ) {
        throw new ProviderError('server', 'stream_interrupted');
      }
      throw failure;
    }
  };

  return {
    stream,
    test: providerTest(stream),
    async listModels(signal) {
      try {
        const models = [];
        for await (const model of client.models.list({}, { signal })) {
          models.push({
            id: model.id,
            name: model.display_name,
            efforts: efforts(model),
            price: anthropicPrice(model.id),
          });
        }
        return models;
      } catch (error) {
        throw normalizeError(error, signal, {
          connectionError: error instanceof Anthropic.APIConnectionError,
        });
      }
    },
  };
}
