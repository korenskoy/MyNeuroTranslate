import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const output = [
  '<s id="1">Прочитайте <g1><g2>документацию</g2></g1> или запустите <x1/>.</s>',
  ...Array.from(
    { length: 19 },
    (_, i) => `<s id="${i + 2}">Тестовый сегмент.</s>`,
  ),
];

export async function startMock() {
  const calls = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end('{"data":[]}');
      return;
    }

    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    calls.push(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    if (request.url?.endsWith('/responses')) {
      const item = {
        id: 'msg_probe',
        type: 'message',
        role: 'assistant',
        status: 'in_progress',
        content: [],
      };
      const result = {
        id: 'resp_probe',
        object: 'response',
        model: body.model,
        status: 'in_progress',
        output: [],
      };
      emit({ type: 'response.created', response: result });
      emit({ type: 'response.output_item.added', output_index: 0, item });
      for (const line of output) {
        await delay(15);
        emit({
          type: 'response.output_text.delta',
          item_id: item.id,
          output_index: 0,
          content_index: 0,
          delta: line + '\n',
        });
      }
      const content = {
        type: 'output_text',
        text: output.join('\n'),
        annotations: [],
      };
      const done = { ...item, status: 'completed', content: [content] };
      emit({ type: 'response.output_item.done', output_index: 0, item: done });
      emit({
        type: 'response.completed',
        response: {
          ...result,
          status: 'completed',
          output: [done],
          usage: {
            input_tokens: 230,
            output_tokens: 150,
            total_tokens: 380,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        },
      });
    } else {
      const chunk = (choices, extra = {}) =>
        emit({
          id: 'chatcmpl_probe',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices,
          ...extra,
        });
      for (const line of output) {
        await delay(15);
        chunk([
          { index: 0, delta: { content: line + '\n' }, finish_reason: null },
        ]);
      }
      chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]);
      chunk([], {
        usage: {
          prompt_tokens: 230,
          completion_tokens: 150,
          total_tokens: 380,
        },
      });
    }
    response.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    calls,
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
