import { ProviderError, type ErrorCode } from './errors';
import { providerTest, type TranslationProvider } from './types';

const scenarios = [
  'auth',
  'rate_limit',
  'server',
  'refusal',
  'engine_tool_call',
] satisfies ErrorCode[];

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function mockProvider(
  model: string,
  { initialDelay = 500, chunkDelay = 350 } = {},
): TranslationProvider {
  let attempts = 0;
  const stream: TranslationProvider['stream'] = async function* (
    { user },
    signal,
  ) {
    const first = ++attempts === 1;
    if (import.meta.env.MODE === 'e2e') {
      performance.mark('mnt-mock-request', { detail: user });
      if (first && model === 'mock-429')
        throw new ProviderError('rate_limit', 'rate_limit', 650);
      if (first && (model === 'mock-timeout' || model === 'mock-removal')) {
        try {
          await wait(60_000, signal);
        } finally {
          if (signal.aborted) performance.mark('mnt-mock-abort');
        }
      }
    }
    const fast = import.meta.env.MODE === 'e2e' && model === 'mock-performance';
    if (!fast) await wait(initialDelay, signal);
    const failure = scenarios.find((code) => model === `mock-${code}`);
    if (failure) throw new ProviderError(failure);

    const segmentList = user.startsWith('<context>')
      ? user.split('\n<segments>\n')[1]?.split('\n</segments>')[0]
      : undefined;
    const page = segmentList !== undefined;
    const input = segmentList ?? user;
    const parts = input.split(
      /(<\/?s\b[^>]*>|<\/?g\d+>|<x\d+\/>|<x\d+>[^<>]*<\/x\d+>|&(?:amp|lt|gt);)/g,
    );
    let translated = parts
      .map((part, index) =>
        index % 2
          ? part
          : part.replace(/\p{L}+/gu, (word) =>
              Array.from(word).reverse().join(''),
            ),
      )
      .join('');
    if (
      import.meta.env.MODE === 'e2e' &&
      model.startsWith('mock-dropped-markers')
    ) {
      translated = translated.replace(/<x\d+\/>|<x\d+>[^<>]*<\/x\d+>/g, '');
      if (model.endsWith('-and-fragment') && attempts === 2)
        translated = translated.replace(/<s id="5">[\s\S]*?<\/s>/, '');
    }
    const chunks =
      translated.match(page ? /[\s\S]{1,24}/gu : /[\s\S]{1,12}/gu) ?? [];
    if (fast) yield { type: 'text', text: translated };
    else
      for (const chunk of chunks) {
        await wait(page ? Math.min(25, chunkDelay) : chunkDelay, signal);
        yield { type: 'text', text: chunk };
      }
    yield {
      type: 'done',
      stopReason: 'stop',
      usage: {
        inputTokens: user.length,
        outputTokens: translated.length,
      },
    };
  };

  return {
    stream,
    test: providerTest(stream),
    async listModels() {
      return ['mock-translate', ...scenarios.map((code) => `mock-${code}`)].map(
        (id) => ({ id }),
      );
    },
  };
}
