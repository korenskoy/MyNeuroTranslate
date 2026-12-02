import OpenAI from 'openai';
import type { ProviderProfile } from '../settings/types';
import { modelPrice, openRouterPrice, zeroPrice } from '../usage/prices';
import { normalizeError, ProviderError } from './errors';
import { presets } from './presets';
import { providerFetch } from './sdk-fetch';
import { providerTest, type TranslationProvider, type Usage } from './types';

const optionalParameters = ['temperature', 'reasoning_effort'] as const;
export type OptionalParameter = (typeof optionalParameters)[number];

export function isChatModel(id: string): boolean {
  return !/(?:^|[-_./])(?:embedding\d*|embeddings|embed|tts\d*|whisper\d*|transcrib(?:e|er)|transcription|dall[-_]?e|image\d*|imagen\d*|moderation|moderator)(?:$|[-_./:])/i.test(
    id,
  );
}

function unsupportedParameter(error: unknown, sent: Set<OptionalParameter>) {
  if (!(error instanceof OpenAI.BadRequestError)) return;
  if (
    error.code === 'unsupported_parameter' &&
    sent.has(error.param as OptionalParameter)
  )
    return error.param as OptionalParameter;
  const message = error.message.toLowerCase();
  if (
    !/unsupported|not supported|does not support|unrecognized|unknown parameter|only the default/.test(
      message,
    )
  )
    return;
  return [...sent].find(
    (param) => error.param === param || message.includes(param),
  );
}

export function openAICompatibleProvider(
  profile: ProviderProfile,
  apiKey: string,
  rejected: Set<OptionalParameter> = new Set(),
  fetcher?: typeof fetch,
  remember?: (parameter: OptionalParameter) => Promise<void>,
): TranslationProvider {
  const preset = presets[profile.preset];
  if (!apiKey && preset?.key === 'required') throw new ProviderError('auth');
  const ollama = profile.preset === 'ollama';
  const key = ollama ? '' : apiKey;
  const baseURL = profile.baseUrl ?? preset?.baseUrl;
  const client = new OpenAI({
    baseURL,
    apiKey: key || 'unused',
    dangerouslyAllowBrowser: true,
    maxRetries: 2,
    fetch: providerFetch((url, init) => {
      if (!key) {
        const headers = new Headers(init?.headers);
        headers.delete('authorization');
        init = { ...init, headers };
      }
      return (fetcher ?? globalThis.fetch)(url, init);
    }),
  });

  async function start(
    request: Parameters<TranslationProvider['stream']>[0],
    signal: AbortSignal,
  ) {
    const params: OpenAI.ChatCompletionCreateParamsStreaming = {
      model: profile.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      stream: true,
      stream_options: { include_usage: true },
      ...(profile.preset === 'openai'
        ? { max_completion_tokens: request.maxTokens }
        : { max_tokens: request.maxTokens }),
      ...(!rejected.has('temperature') &&
        profile.params.temperature !== undefined && {
          temperature: profile.params.temperature,
        }),
      ...(!rejected.has('reasoning_effort') &&
        profile.params.reasoningEffort !== undefined && {
          reasoning_effort: profile.params.reasoningEffort,
        }),
    };
    const sent = new Set(
      optionalParameters.filter((parameter) => params[parameter] !== undefined),
    );
    for (;;) {
      try {
        return await client.chat.completions.create(params, {
          signal,
          maxRetries: request.onActivity ? 0 : undefined,
        });
      } catch (error) {
        const parameter = unsupportedParameter(error, sent);
        if (!parameter) throw error;
        rejected.add(parameter);
        await remember?.(parameter);
        sent.delete(parameter);
        delete params[parameter];
      }
    }
  }

  const stream: TranslationProvider['stream'] = async function* (
    request,
    signal,
  ) {
    const release = Promise.withResolvers<void>();
    let opened = false;
    try {
      if (ollama) {
        const acquired = Promise.withResolvers<void>();
        void navigator.locks
          .request('myneurotranslate-ollama', { signal }, () => {
            acquired.resolve();
            return release.promise;
          })
          .catch(acquired.reject);
        await acquired.promise;
      }
      const response = await start(request, signal);
      opened = true;
      let stopReason: string | null = null;
      let usage: Usage | undefined;
      let hasText = false;
      let refused = false;
      for await (const chunk of response) {
        request.onActivity?.();
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) stopReason = choice.finish_reason;
        refused ||= Boolean(
          choice?.delta?.refusal || stopReason === 'content_filter',
        );
        const text = !refused && choice?.delta?.content;
        if (text) {
          hasText ||= Boolean(text.trim());
          yield { type: 'text', text };
        }
        if (chunk.usage) {
          const { prompt_tokens, completion_tokens } = chunk.usage;
          const reportedCost =
            'cost' in chunk.usage ? chunk.usage.cost : undefined;
          usage = {
            model: chunk.model || profile.model,
            inputTokens: prompt_tokens,
            outputTokens: completion_tokens,
            cacheReadInputTokens:
              chunk.usage.prompt_tokens_details?.cached_tokens ?? undefined,
            costUsd: ollama
              ? 0
              : typeof reportedCost === 'number' &&
                  Number.isFinite(reportedCost) &&
                  reportedCost >= 0
                ? reportedCost
                : undefined,
          };
        }
      }
      signal.throwIfAborted();
      const code = refused
        ? 'refusal'
        : stopReason === 'length'
          ? 'too_long'
          : stopReason && !hasText
            ? 'bad_output'
            : undefined;
      if (code) {
        const error = new ProviderError(code);
        error.usage = usage;
        throw error;
      }
      if (!stopReason) throw new ProviderError('server', 'stream_interrupted');
      yield { type: 'done', stopReason, usage };
    } catch (error) {
      const failure = normalizeError(error, signal, {
        ollama,
        connectionError: error instanceof OpenAI.APIConnectionError,
      });
      if (opened && ['server', 'network'].includes(failure.code))
        throw new ProviderError('server', 'stream_interrupted');
      throw failure;
    } finally {
      release.resolve();
    }
  };

  return {
    stream,
    test: providerTest(stream),
    async listModels(signal) {
      try {
        const models = [];
        for await (const model of client.models.list({ signal })) {
          if (!isChatModel(model.id)) continue;
          const price = ollama
            ? zeroPrice
            : profile.preset === 'openrouter' && 'pricing' in model
              ? openRouterPrice(model.pricing)
              : modelPrice(profile, model.id);
          models.push({ id: model.id, price });
        }
        return models;
      } catch (error) {
        throw normalizeError(error, signal, {
          ollama,
          connectionError: error instanceof OpenAI.APIConnectionError,
        });
      }
    },
  };
}
