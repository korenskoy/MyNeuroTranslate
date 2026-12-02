import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { batch, system, injection } from './batch.mjs';
import { startMock } from './mock.mjs';

const root = resolve('.spikes-tmp');
await mkdir(root, { recursive: true });
const run = await mkdtemp(root + '/opencode-run-');
const cwd = resolve(run, 'cwd');
const configDir = resolve(run, 'config/opencode');
const config = resolve(configDir, 'opencode.json');
await Promise.all([mkdir(cwd), mkdir(configDir, { recursive: true })]);
const real = process.argv.includes('--free');
const mock = real ? undefined : await startMock();

const providerID = real ? 'opencode' : 'probe';
const id = real ? 'deepseek-v4.1-flash-free' : 'translator';
const variant = real ? 'phase0-low' : 'low';
const model = `${providerID}/${id}`;
const password = randomBytes(24).toString('base64url');
const deny = { action: '*', resource: '*', effect: 'deny' };
const env = {
  PATH: process.env.PATH,
  TMPDIR: run,
  XDG_CONFIG_HOME: resolve(run, 'config'),
  XDG_DATA_HOME: resolve(run, 'data'),
  XDG_CACHE_HOME: resolve(run, 'cache'),
  XDG_STATE_HOME: resolve(run, 'state'),
  OPENCODE_CONFIG: config,
  OPENCODE_PASSWORD: password,
  ...(!real ? { OPENCODE_DISABLE_MODELS_FETCH: 'true' } : {}),
  OPENCODE_DISABLE_CLAUDE_CODE: 'true',
  OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
  OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
};

await writeFile(
  config,
  JSON.stringify({
    update: 'disable',
    automations: false,
    default_agent: 'translate',
    model,
    small_model: model,
    agents: {
      translate: {
        mode: 'primary',
        description: 'Translate text',
        system,
        permissions: [deny],
      },
    },
    permissions: [deny],
    policies: [
      { action: 'tool.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: providerID, effect: 'allow' },
    ],
    providers: mock
      ? {
          probe: {
            name: 'Loopback fixture',
            package: '@opencode/ai/providers/openai-compatible',
            settings: { baseURL: mock.baseURL, apiKey: 'local-mock' },
            models: {
              translator: {
                modelID: 'translator',
                capabilities: {
                  tools: true,
                  input: ['text'],
                  output: ['text'],
                },
                limit: { context: 32768, output: 8192 },
                variants: [{ id: 'low', body: { reasoning_effort: 'low' } }],
                cost: { input: 1, output: 2 },
              },
            },
          },
        }
      : {
          opencode: {
            models: {
              [id]: {
                variants: [{ id: variant, body: { reasoning_effort: 'low' } }],
              },
            },
          },
        },
  }),
);

function launch(args) {
  const child = spawn('opencode', args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  const done = new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stderr: Buffer.concat(stderr).toString() });
    }),
  );
  const timer = setTimeout(() => child.kill(), 40_000);
  return { child, done, lines: createInterface({ input: child.stdout }) };
}

async function command(args, onLine = () => {}) {
  const { done, lines } = launch(args);
  for await (const line of lines) onLine(line);
  return done;
}

async function probeRun() {
  const start = performance.now();
  let first, usage, sessionId;
  const eventTypes = new Set();
  let text = '';
  const result = await command(
    [
      '--standalone',
      'run',
      '--format',
      'json',
      '--archived',
      '--agent',
      'translate',
      '--model',
      `${model}#${variant}`,
      batch(true),
    ],
    (line) => {
      const event = JSON.parse(line);
      eventTypes.add(event.type);
      sessionId ??= event.sessionID;
      if (event.type === 'text') {
        first ??= performance.now() - start;
        text += event.part?.text ?? '';
      }
      if (event.type === 'step_finish')
        usage = { tokens: event.part?.tokens, cost: event.part?.cost };
      if (event.type === 'error') console.log('run error', event.error);
    },
  );
  console.log('run', {
    ...result,
    sessionId,
    firstMs: first === undefined ? null : Math.round(first),
    totalMs: Math.round(performance.now() - start),
    usage,
    events: [...eventTypes],
    segmentCount: [...text.matchAll(/<\/s>/g)].length,
  });
  return sessionId;
}

async function probeServe(runId) {
  const { child, done, lines } = launch([
    'serve',
    '--hostname',
    '127.0.0.1',
    '--port',
    '0',
  ]);
  const ready = Promise.withResolvers();
  lines.on('line', (line) => {
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (url) ready.resolve(url);
  });
  const abort = new AbortController();
  try {
    const baseURL = await Promise.race([
      ready.promise,
      done.then((result) => {
        throw new Error(JSON.stringify(result));
      }),
    ]);
    const headers = {
      'Content-Type': 'application/json',
      'x-opencode-directory': cwd,
      Authorization:
        'Basic ' + Buffer.from('opencode:' + password).toString('base64'),
    };
    async function request(path, method = 'GET', data) {
      const response = await fetch(baseURL + path, {
        method,
        headers,
        body: data && JSON.stringify(data),
        signal: abort.signal,
      });
      if (!response.ok)
        throw new Error(
          `${method} ${path}: ${response.status} ${(await response.text()).slice(0, 900)}`,
        );
      return response.status === 204 ? undefined : response.json();
    }

    if (runId) {
      const found = await request('/api/session/' + runId);
      const fromRun = found.data ?? found;
      console.log(
        'run archived',
        !!(
          fromRun.archivedAt ??
          fromRun.time?.archived ??
          fromRun.archived ??
          fromRun.timestamps?.archived
        ),
      );
      await request('/api/session/' + runId, 'DELETE');
    }
    const created = await request('/api/session', 'POST', {
      title: 'Phase 0 fixture',
      directory: cwd,
    });
    const id = created.data?.id;
    if (!id) throw new Error('No session ID in ' + JSON.stringify(created));
    const session = '/api/session/' + id;
    try {
      await request(session + '/model', 'POST', {
        model: { providerID, id: model.split('/')[1], variant },
      });
      await request(session, 'PATCH', { archived: true });
      console.log(
        'serve archive state before prompt',
        (await request(session)).data.time,
      );

      const response = await fetch(baseURL + '/api/event', {
        headers,
        signal: abort.signal,
      });
      if (!response.ok || !response.body)
        throw new Error('Cannot open OpenCode event stream');
      const streamed = createInterface({
        input: Readable.fromWeb(response.body),
      });
      streamed.on('error', () => {});
      const start = performance.now();
      await request(session + '/prompt', 'POST', {
        text: batch(true),
      });
      const events = new Set();
      let first, usage;
      let text = '';
      for await (const line of streamed) {
        if (!line.startsWith('data:')) continue;
        const frame = JSON.parse(line.slice(5));
        const event = frame.payload ?? frame;
        const data = event.properties ?? event.data ?? event;
        if (data.sessionID !== id) continue;
        const type = event.type;
        events.add(type);
        if (type === 'session.text.delta') {
          first ??= performance.now() - start;
          text += data.delta ?? data.text ?? '';
        }
        if (type === 'session.step.ended')
          usage = { tokens: data.tokens ?? data.usage, cost: data.cost };
        if (
          type === 'session.execution.succeeded' ||
          type === 'session.execution.failed'
        )
          break;
      }
      console.log('serve', {
        firstMs: first === undefined ? null : Math.round(first),
        totalMs: Math.round(performance.now() - start),
        segmentCount: [...text.matchAll(/<\/s>/g)].length,
        usage,
        archivedAfterPrompt: Boolean(
          (await request(session)).data.time.archived,
        ),
        events: [...events],
      });
    } finally {
      await request(session, 'DELETE');
    }
  } finally {
    abort.abort();
    child.kill();
    await done;
  }
}

try {
  const models = await command(['--standalone', 'models'], (line) =>
    console.log('model', line),
  );
  if (models.code) console.log('models stderr', models.stderr);
  const runId = await probeRun();
  await probeServe(runId);
} finally {
  console.log(
    'wire requests',
    mock?.calls.map((body) => ({
      model: body.model,
      effort: body.reasoning_effort,
      tools: body.tools?.map((tool) => tool.function?.name ?? tool.type) ?? [],
      systemFound: body.messages?.some(
        (message) =>
          message.role === 'system' && message.content.includes(system),
      ),
      receivedInjection: JSON.stringify(body.messages).includes(injection),
    })),
  );
  console.log('isolated run directory', run);
  mock?.close();
}
