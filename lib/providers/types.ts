import type { Effort, Price } from '../settings/types';

export type Usage = {
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  costUsd?: number;
  billing?: 'subscription';
  iterations?: (Omit<Usage, 'iterations'> & { model: string })[];
};
export type ModelInfo = {
  id: string;
  name?: string;
  price?: Price;
  efforts?: Effort[];
  variants?: string[];
};
export type TranslationRequest = {
  system: string;
  user: string;
  maxTokens: number;
  onActivity?: () => void;
};
export type TranslationEvent =
  | { type: 'text'; text: string }
  | { type: 'done'; stopReason: string; usage?: Usage };
type TranslationCompleted = (
  request: TranslationRequest,
  output: string,
  usage?: Usage,
) => Promise<void>;
export interface TranslationProvider {
  stream(
    request: TranslationRequest,
    signal: AbortSignal,
  ): AsyncIterable<TranslationEvent>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  test(signal: AbortSignal, completed?: TranslationCompleted): Promise<number>;
}

export function providerTest(
  stream: TranslationProvider['stream'],
): TranslationProvider['test'] {
  return async (signal, completed) => {
    const start = performance.now();
    const request = {
      system: 'Translate into Spanish. Return only the translation.',
      user: 'Hello.',
      maxTokens: 1024,
    };
    let output = '';
    for await (const event of stream(request, signal)) {
      if (event.type === 'done') {
        const latency = Math.round(performance.now() - start);
        await completed?.(request, output, event.usage);
        return latency;
      }
      output += event.text;
    }
    throw new Error('Missing stream completion');
  };
}
