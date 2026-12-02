import { spawn, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { batch, system, injection } from './batch.mjs';
import { startMock } from './mock.mjs';

const real = process.argv.includes('--real');
const bridgePolicy = process.argv.includes('--bridge-policy');
const root = resolve('.spikes-tmp');
await mkdir(root, { recursive: true });
const run = await mkdtemp(root + '/codex-run-');
const cwd = resolve(run, 'cwd');
const isolated = resolve(run, 'config');
const instructions = resolve(run, 'system.txt');
await Promise.all([
  mkdir(cwd),
  mkdir(isolated),
  writeFile(instructions, system),
]);
const mock = real ? undefined : await startMock();

const env = { PATH: process.env.PATH, TMPDIR: run, CODEX_HOME: isolated };
if (real)
  await symlink(
    resolve(homedir(), '.codex/auth.json'),
    resolve(isolated, 'auth.json'),
  );

const requiredFeatures = [
  'shell_tool',
  'unified_exec',
  'unified_exec_tty',
  'shell_snapshot',
  'apps',
  'browser_use',
  'browser_use_external',
  'browser_use_full_cdp_access',
  'browser_annotation_api',
  'computer_use',
  'in_app_browser',
  'in_app_local_automation',
  'image_generation',
  'view_image',
  'plugins',
  'plugin_sharing',
  'remote_plugin',
  'hooks',
  'multi_agent',
  'multi_agent_v2',
  'multi_agent_v2_dynamic_tools',
  'runtime_agent_instances',
  'code_mode_host',
  'tool_suggest',
  'sleep_tool',
  'goals',
  'workspace_dependencies',
  'collaboration_modes',
  'apply_patch_freeform',
  'apply_patch_streaming_events',
  'tool_call_mcp_elicitation',
  'skill_mcp_dependency_install',
  'skill_search',
  'auth_elicitation',
  'prediction_preserve_parent_tools',
  'incremental_tools',
  'incremental_tools_legacy',
  'incremental_tools_legacy_gcp',
  'worktrees',
  'tool_search_always_defer_mcp_tools',
  ...(bridgePolicy
    ? [
        'default_mode_request_user_input',
        'request_permissions_tool',
        'memories',
        'remote_control',
      ]
    : []),
];

const features = execFileSync('codex', ['features', 'list'], {
  env,
  cwd,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
});
await writeFile(resolve(run, 'features.txt'), features);
const known = new Set(features.split('\n').map((line) => line.split(/\s+/)[0]));
const disabled = requiredFeatures.filter((feature) => known.has(feature));
await writeFile(
  resolve(isolated, 'config.toml'),
  [
    'web_search = "disabled"',
    'approval_policy = "never"',
    'sandbox_mode = "read-only"',
    'cli_auth_credentials_store = "file"',
    'project_doc_max_bytes = 0',
    '[analytics]',
    'enabled = false',
    '',
    ...(mock
      ? [
          '[model_providers.probe]',
          'name = "Loopback fixture"',
          `base_url = "${mock.baseURL}"`,
          'wire_api = "responses"',
          'requires_openai_auth = false',
        ]
      : []),
  ].join('\n'),
);

const flags = disabled.flatMap((feature) => ['--disable', feature]);
const prompt = batch(!real || process.argv.includes('--injection'));

function codex(args) {
  const child = spawn('codex', args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const errors = [];
  child.stderr.on('data', (part) => errors.push(part));
  const timer = setTimeout(() => child.kill(), 45_000);
  const exited = new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, errors: Buffer.concat(errors).toString() });
    }),
  );
  const lines = createInterface({ input: child.stdout });
  return { child, exited, lines };
}

let model =
  process.env.MNT_CODEX_MODEL ?? (real ? 'gpt-6.2-sol' : 'gpt-5.4-mini');
let effort = process.env.MNT_CODEX_EFFORT ?? 'low';

async function probeServer() {
  const { child, exited, lines } = codex(['app-server', ...flags]);
  let counter = 0;
  const pending = new Map();
  const events = [];
  let first = null;
  let text = '';
  let started;
  function send(method, params, notification = false) {
    const id = ++counter;
    const frame = notification ? { method, params } : { id, method, params };
    child.stdin.write(JSON.stringify(frame) + '\n');
    if (!notification)
      return new Promise((resolve, reject) =>
        pending.set(id, { resolve, reject }),
      );
  }
  const complete = Promise.withResolvers();
  lines.on('line', (line) => {
    const frame = JSON.parse(line);
    if (frame.id && !frame.method) {
      const rpc = pending.get(frame.id);
      if (frame.error) rpc?.reject(new Error(JSON.stringify(frame.error)));
      else rpc?.resolve(frame.result);
      pending.delete(frame.id);
      return;
    }
    events.push(frame);
    if (frame.method === 'item/agentMessage/delta') {
      first ??= performance.now() - started;
      text += frame.params.delta;
    }
    if (frame.method === 'turn/completed') complete.resolve(frame.params.turn);
  });
  try {
    await Promise.race([
      (async () => {
        await send('initialize', {
          clientInfo: { name: 'phase0', version: '0.1.0' },
          ...(bridgePolicy && {
            capabilities: { experimentalApi: true, requestAttestation: false },
          }),
        });
        send('initialized', {}, true);
        const { data } = await send('model/list', { limit: 50 });
        console.log(
          'models',
          data.map(({ model, supportedReasoningEfforts }) => [
            model,
            supportedReasoningEfforts.map((e) => e.reasoningEffort),
          ]),
        );
        if (real && !process.env.MNT_CODEX_MODEL) {
          const desired =
            data.find((entry) => entry.model === model) ??
            data.find((entry) => entry.isDefault);
          if (desired) {
            model = desired.model;
            effort =
              desired.supportedReasoningEfforts[0]?.reasoningEffort ??
              desired.defaultReasoningEffort;
          }
        }
        const { thread } = await send('thread/start', {
          ...(mock ? { modelProvider: 'probe' } : {}),
          model,
          cwd,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          baseInstructions: system,
          ephemeral: true,
        });
        started = performance.now();
        await send('turn/start', {
          threadId: thread.id,
          input: [{ type: 'text', text: prompt }],
          effort,
          ...(bridgePolicy && {
            collaborationMode: {
              mode: 'default',
              settings: {
                model,
                reasoning_effort: effort,
                developer_instructions: '',
              },
            },
          }),
        });
        const result = await complete.promise;
        console.log('app-server', {
          model,
          effort,
          firstMs: first === null ? null : Math.round(first),
          totalMs: Math.round(performance.now() - started),
          status: result.status,
          error: result.error,
          segmentCount: [...text.matchAll(/<\/s>/g)].length,
          usage: events.findLast(
            (event) => event.method === 'thread/tokenUsage/updated',
          )?.params.tokenUsage,
          itemTypes: [
            ...new Set(events.flatMap((e) => e.params?.item?.type ?? [])),
          ],
        });
      })(),
      exited.then(({ errors }) => {
        throw new Error(errors);
      }),
    ]);
  } finally {
    child.kill();
    await exited;
  }
}

async function probeExec() {
  const start = performance.now();
  const { child, exited, lines } = codex([
    'exec',
    ...flags,
    '--json',
    '--ephemeral',
    '--ignore-rules',
    '--skip-git-repo-check',
    '-m',
    model,
    '-c',
    `model_reasoning_effort="${effort}"`,
    '-c',
    `model_instructions_file=${JSON.stringify(instructions)}`,
    ...(mock ? ['-c', 'model_provider="probe"'] : []),
    '-',
  ]);
  child.stdin.end(prompt);
  let first = null;
  let text = '';
  let usage;
  const items = new Set();
  const failures = [];
  for await (const line of lines) {
    const event = JSON.parse(line);
    if (event.item?.type) items.add(event.item.type);
    if (
      event.type === 'item.completed' &&
      event.item?.type === 'agent_message'
    ) {
      first ??= performance.now() - start;
      text += event.item.text;
    }
    if (event.type === 'turn.completed') usage = event.usage;
    if (
      event.type === 'error' ||
      event.type === 'turn.failed' ||
      event.item?.type === 'error'
    ) {
      failures.push(
        event.message ?? event.error?.message ?? event.item?.message,
      );
    }
  }
  const { code, errors } = await exited;
  console.log('exec', {
    code,
    model,
    effort,
    firstMs: first === null ? null : Math.round(first),
    totalMs: Math.round(performance.now() - start),
    usage,
    segmentCount: [...text.matchAll(/<\/s>/g)].length,
    itemTypes: [...items],
    failures: failures.slice(-2),
  });
  if (code !== 0) console.error(errors.slice(-1600));
}

try {
  if (!process.argv.includes('--exec-only')) await probeServer();
  if (!process.argv.includes('--server-only')) await probeExec();
  if (mock)
    console.log(
      'wire requests',
      mock.calls.map((body) => ({
        model: body.model,
        reasoning: body.reasoning,
        tools: body.tools?.map((tool) => tool.name ?? tool.type),
        baseInstructionsMatch: body.instructions === system,
        instructionFoundInInput: body.input?.some((item) =>
          item.content?.some((part) => part.text?.includes(system)),
        ),
        requestKeys: Object.keys(body),
        receivedInjection: JSON.stringify(body.input).includes(injection),
      })),
    );
  console.log('isolated run directory', run);
} finally {
  mock?.close();
}
