import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

if (process.argv[2] === 'features') {
  console.log(
    'shell_tool stable true\ndefault_mode_request_user_input development false',
  );
  process.exit(0);
}
assert(process.argv.includes('app-server'));
assert(process.argv.includes('shell_tool'));
assert(process.argv.includes('default_mode_request_user_input'));
const lines = createInterface({ input: process.stdin });
let turn = 0;
const send = (frame) => console.log(JSON.stringify(frame));
for await (const line of lines) {
  const { id, method, params } = JSON.parse(line);
  const reply = (result = {}) => send({ id, result });
  const event = (method, data) =>
    send({
      method,
      params: { threadId: 'translation', turnId: String(turn), ...data },
    });
  switch (method) {
    case 'initialize':
      reply({ userAgent: 'fake-codex/0.172.0' });
      break;
    case 'account/read':
      reply({ account: { type: 'chatgpt' } });
      break;
    case 'model/list':
      reply({
        data: [
          {
            model: 'fixture',
            displayName: 'Translator fixture',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
          },
        ],
        nextCursor: null,
      });
      break;
    case 'thread/start':
      assert.equal(params.ephemeral, true);
      assert.equal(params.sandbox, 'read-only');
      assert.equal(params.approvalPolicy, 'never');
      assert.match(params.baseInstructions, /translate/i);
      reply({ thread: { id: 'translation' } });
      break;
    case 'turn/start': {
      assert.equal(params.collaborationMode.mode, 'default');
      turn++;
      const running = { id: String(turn), status: 'inProgress' };
      reply({ turn: running });
      event('turn/started', { turn: running });
      const scenario = params.input[0].text;
      if (scenario === 'crash') process.exit(7);
      if (scenario === 'tool') {
        event('item/started', { item: { type: 'commandExecution' } });
        break;
      }
      if (scenario === 'permission') {
        send({
          id: 'permission',
          method: 'item/tool/requestUserInput',
          params: {},
        });
        break;
      }
      if (scenario === 'hold') break;
      if (scenario.startsWith('<context>') && scenario.includes('<segments>')) {
        for (const [segment] of scenario.matchAll(
          /<s id="\d+">[\s\S]*?<\/s>/g,
        )) {
          const translated = segment.replace(
            /^(<s\b[^>]*>(?:<\/?g\d+>|<x\d+\/>|<x\d+>[^<>]*<\/x\d+>)*)/,
            '$1ES: ',
          );
          event('item/agentMessage/delta', { delta: translated.slice(0, 17) });
          event('item/agentMessage/delta', { delta: translated.slice(17) });
        }
      } else {
        event('item/agentMessage/delta', {
          delta: scenario === 'large' ? '🦊\u0000'.repeat(200_000) : 'Hola, ',
        });
        event('item/agentMessage/delta', { delta: 'amigo.' });
      }
      event('thread/tokenUsage/updated', {
        tokenUsage: {
          total: {
            inputTokens: 18,
            outputTokens: 6,
            cachedInputTokens: 2,
            cacheWriteInputTokens: 0,
          },
        },
      });
      event('turn/completed', { turn: { ...running, status: 'completed' } });
      break;
    }
    case 'turn/interrupt':
      reply();
      event('turn/completed', {
        turn: { id: params.turnId, status: 'interrupted' },
      });
      break;
    case 'thread/unsubscribe':
      reply();
      break;
  }
}
