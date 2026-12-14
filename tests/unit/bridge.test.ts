// @vitest-environment node
import { spawn } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { endianness } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decodeFrames,
  encodeFrame,
  encodeResponse,
  maxFrameBytes,
} from '../../bridge/framing';
import { appData, stableExecutable } from '../../bridge/paths';
import type {
  EngineName,
  NativeRequest,
  NativeResponse,
} from '../../lib/messaging/native';
import { fakeEngine, quote } from '../fixtures/bridge';

describe('native messaging', () => {
  it('reads native byte order, UTF-8, coalesced and fragmented messages', async () => {
    const first = { text: 'Привет 🦊' };
    const encoded = encodeFrame(first);
    const length =
      endianness() === 'LE' ? encoded.readUInt32LE() : encoded.readUInt32BE();
    expect(length).toBe(Buffer.byteLength(JSON.stringify(first)));
    const next = encodeFrame({ type: 'hello' });
    expect(
      await Array.fromAsync(
        decodeFrames(
          Readable.from([
            encoded.subarray(0, 1),
            encoded.subarray(1, 8),
            Buffer.concat([encoded.subarray(8), next]),
          ]),
        ),
      ),
    ).toEqual([first, { type: 'hello' }]);
  });

  it('rejects invalid sizes and truncated frames', async () => {
    for (const bytes of [
      Buffer.alloc(4, 0xff),
      encodeFrame({ x: 1 }).subarray(0, -1),
    ])
      await expect(
        Array.fromAsync(decodeFrames(Readable.from([bytes]))),
      ).rejects.toThrow();
  });

  it('splits large deltas without breaking character pairs or the message limit', async () => {
    const text = ' '.repeat(131_071) + '🦊\0'.repeat(300_000);
    const frames = [...encodeResponse({ type: 'delta', id: 'x', text })];
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((frame) => frame.length <= maxFrameBytes + 4)).toBe(
      true,
    );
    const output = (await Array.fromAsync(
      decodeFrames(Readable.from(frames)),
    )) as { text: string }[];
    expect(output.map((frame) => frame.text).join('')).toBe(text);
    expect(output.every(({ text }) => text.isWellFormed())).toBe(true);
  });
});

let dir: string;
let clean: (() => Promise<void>) | undefined;
beforeEach(async () => {
  const scratch =
    process.platform === 'darwin' ? '/tmp' : resolve('.spikes-tmp');
  await mkdir(scratch, { recursive: true });
  dir = await mkdtemp(join(scratch, 'bridge-unit-'));
});
afterEach(async () => {
  await clean?.();
  clean = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function startBridge(openCodeDb = ':memory:') {
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', 'bridge/host.ts'],
    {
      env: {
        ...process.env,
        HOME: dir,
        XDG_CACHE_HOME: dir,
        OPENCODE_DB: openCodeDb,
        CODEX_HOME: join(dir, '.codex'),
        MNT_BRIDGE_DATA: dir,
        MNT_CODEX_BIN: await fakeEngine(dir, 'codex'),
        MNT_OPENCODE_BIN: await fakeEngine(dir, 'opencode'),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const exited = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  clean = async () => {
    child.stdin.end();
    await exited;
  };
  const reader = decodeFrames(child.stdout);
  const send = (frame: unknown) => child.stdin.write(encodeFrame(frame));
  async function collect(id: string) {
    const frames: NativeResponse[] = [];
    while (true) {
      const { value, done } = await reader.next();
      if (done) throw new Error('Bridge closed');
      const frame = value as NativeResponse;
      if (frame.id !== id) continue;
      frames.push(frame);
      if (['hello', 'done', 'error'].includes(frame.type)) return frames;
    }
  }
  let seq = 0;
  function translation(engine: EngineName, user: string): NativeRequest {
    return {
      id: String(++seq),
      type: 'translate',
      engine,
      model: engine === 'codex' ? 'fixture' : 'probe/fixture-free',
      effort: engine === 'codex' ? 'low' : 'fast',
      system: 'Translate into Spanish',
      user,
    };
  }
  return {
    send,
    collect,
    translation,
    async request(frame: NativeRequest) {
      send(frame);
      return await collect(frame.id);
    },
    async cancel(frame: NativeRequest) {
      send(frame);
      await delay(250);
      send({ type: 'cancel', id: frame.id });
      return await collect(frame.id);
    },
  };
}

it('validates bridge requests and handles Codex deltas, usage, tools, cancellation and restart', async () => {
  const bridge = await startBridge();
  const hello = await bridge.request({
    type: 'hello',
    id: 'hello',
    engine: 'codex',
  });
  expect(hello[0]).toMatchObject({
    engines: {
      codex: {
        found: true,
        authorized: true,
        version: '0.172.0',
        models: [{ id: 'fixture', variants: ['low'] }],
      },
    },
  });
  bridge.send({ type: 'translate', id: 'bad', engine: 'invalid' });
  expect((await bridge.collect('bad')).at(-1)).toMatchObject({
    code: 'bad_output',
  });
  expect(
    (await bridge.request(bridge.translation('codex', 'ok'))).map(
      ({ type }) => type,
    ),
  ).toEqual(['delta', 'delta', 'done']);
  const large = await bridge.request(bridge.translation('codex', 'large'));
  expect(large.filter(({ type }) => type === 'delta').length).toBeGreaterThan(
    2,
  );
  expect(
    (await bridge.cancel(bridge.translation('codex', 'hold'))).at(-1),
  ).toMatchObject({ code: 'aborted' });
  for (const [scenario, code] of [
    ['tool', 'engine_tool_call'],
    ['permission', 'engine_tool_call'],
    ['crash', 'server'],
  ] as const) {
    expect(
      (await bridge.request(bridge.translation('codex', scenario))).at(-1),
    ).toMatchObject({ code });
  }
  expect(
    (await bridge.request(bridge.translation('codex', 'ok'))).at(-1),
  ).toMatchObject({
    type: 'done',
    usage: { inputTokens: 18, outputTokens: 6, billing: 'subscription' },
  });
}, 15_000);

it.each([
  ['waits for the OpenCode Go catalog', true],
  ['keeps available models when the OpenCode account has no Go catalog', false],
])(
  '%s',
  async (_title, hasGo) => {
    const path = join(dir, 'opencode.db');
    const db = new DatabaseSync(path);
    db.exec(`
    CREATE TABLE credential (
      id, integration_id, label, value, connector_id, method_id, active
    );
  `);
    db.prepare(
      "INSERT INTO credential VALUES ('fixture', 'opencode', 'OpenCode', ?, NULL, NULL, 1)",
    ).run(JSON.stringify({ type: 'oauth', access: hasGo ? 'go' : 'no-go' }));
    db.close();
    const bridge = await startBridge(path);
    const [hello] = await bridge.request({
      type: 'hello',
      id: 'hello',
      engine: 'opencode',
    });
    expect(hello).toMatchObject({
      engines: {
        opencode: {
          authorized: true,
          models: [
            { id: 'probe/fixture-free' },
            ...(hasGo ? [{ id: 'opencode-go/fixture' }] : []),
          ],
        },
      },
    });
  },
  10_000,
);

it('authenticates to OpenCode and deletes sessions after completion, tool calls, cancellation, errors and restart', async () => {
  const bridge = await startBridge();
  expect(
    (
      await bridge.request({ type: 'hello', id: 'hello', engine: 'opencode' })
    )[0],
  ).toMatchObject({
    engines: {
      opencode: {
        found: true,
        authorized: false,
        version: '2.4.2',
        models: [{ id: 'probe/fixture-free', variants: ['fast'] }],
      },
    },
  });
  const events = () => readFile(join(dir, 'fixture-sessions'), 'utf8');
  expect(await events()).toBe('stale removed\n');
  expect(
    (await bridge.request(bridge.translation('opencode', 'ok'))).at(-1),
  ).toMatchObject({
    type: 'done',
    usage: { inputTokens: 9, outputTokens: 3, costUsd: 0.00021 },
  });
  expect(await events()).toMatch(/created\nprompt\ndeleted\n$/);
  for (const [scenario, code] of [
    ['tool', 'engine_tool_call'],
    ['permission', 'engine_tool_call'],
    ['rate', 'rate_limit'],
  ] as const) {
    expect(
      (await bridge.request(bridge.translation('opencode', scenario))).at(-1),
    ).toMatchObject({ code });
    expect(await events()).toMatch(/prompt\ninterrupted\ndeleted\n$/);
  }
  expect(
    (await bridge.cancel(bridge.translation('opencode', 'hold'))).at(-1),
  ).toMatchObject({ code: 'aborted' });
  expect(await events()).toMatch(/prompt\ninterrupted\ndeleted\n$/);
  expect(
    (await bridge.request(bridge.translation('opencode', 'crash'))).at(-1),
  ).toMatchObject({ type: 'error' });
  expect(
    (await bridge.request(bridge.translation('opencode', 'ok'))).at(-1),
  ).toMatchObject({ type: 'done' });
}, 15_000);

it('installs only detected profiles and uninstalls with a replacement root', async () => {
  const mac = process.platform === 'darwin';
  const chrome = join(
    dir,
    mac ? 'Library/Application Support/Google/Chrome' : '.config/google-chrome',
    'NativeMessagingHosts',
  );
  const firefox = join(
    dir,
    mac
      ? 'Library/Application Support/Mozilla/NativeMessagingHosts'
      : '.mozilla/native-messaging-hosts',
  );
  const absent = join(
    dir,
    mac ? 'Library/Application Support/Chromium' : '.config/chromium',
    'NativeMessagingHosts',
  );
  await mkdir(join(chrome, '..'), { recursive: true });
  await mkdir(join(firefox, '..'), { recursive: true });
  const engineDir = join(dir, "directory with 'quotes'");
  await mkdir(engineDir);
  const codex = await fakeEngine(engineDir, 'codex');
  const opencode = await fakeEngine(engineDir, 'opencode');
  const shell = join(dir, 'login-shell');
  await writeFile(
    shell,
    [
      '#!/bin/sh',
      'test "$1" = "-lc" || exit 1',
      'case "$2" in',
      "'command -v codex') printf '%s\\n' " + quote(codex) + ' ;;',
      "'command -v opencode') printf '%s\\n' " + quote(opencode) + ' ;;',
      '*) exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  const filename = 'com.myneurotranslate.bridge.json';
  const file = (parent: string) => join(parent, filename);
  const read = (parent: string) => readFile(file(parent), 'utf8');
  const run = async (action: string) => {
    const child = spawn(
      process.execPath,
      ['bridge/install.ts', action, '--root', dir],
      { stdio: 'ignore', env: { ...process.env, SHELL: shell } },
    );
    expect(await new Promise((resolve) => child.once('close', resolve))).toBe(
      0,
    );
  };
  await run('install');
  const original = await read(chrome);
  const data = appData(dir, join(dir, '.local/share'));
  const path = join(data, 'bridge-host');
  expect(JSON.parse(original)).toMatchObject({
    path,
    type: 'stdio',
    allowed_origins: ['chrome-extension://eflljbehhcpmiaaligbcebpkoahmoigp/'],
  });
  expect(JSON.parse(await read(firefox))).toMatchObject({
    path,
    allowed_extensions: ['myneurotranslate@example.org'],
  });
  const launcher = await readFile(path, 'utf8');
  expect(launcher).toContain(quote(stableExecutable()));
  const plist = join(
    dir,
    'Library/LaunchAgents/com.myneurotranslate.bridge.plist',
  );
  if (mac) {
    const config = await readFile(plist, 'utf8');
    expect(config).toContain('<key>MNT_OPENCODE_BIN</key>');
    expect(config).toContain(engineDir);
    expect(launcher).toContain('--connect');
  } else {
    for (const binary of [codex, opencode])
      expect(launcher).toContain(quote(binary));
  }
  const socket = join(data, 'ipc/bridge.sock');

  if (mac) {
    const agentPath = join(data, 'bridge/bridge/agent.ts');
    const cellarNode = join(dir, 'Cellar/node@24/old/bin/node');
    const optNode = join(dir, 'opt/node@24/bin/node');
    const preload = join(dir, 'simulate-homebrew.mjs');

    for (const binary of [cellarNode, optNode]) {
      await mkdir(dirname(binary), { recursive: true });
      await symlink(process.execPath, binary);
    }

    await writeFile(
      preload,
      `if (process.argv[1] === ${JSON.stringify(agentPath)})\n` +
        `  Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(cellarNode)} });\n`,
    );

    const agent = spawn(
      process.execPath,
      ['--import', preload, agentPath, socket],
      {
        env: {
          ...process.env,
          HOME: dir,
          MNT_CODEX_BIN: codex,
          MNT_OPENCODE_BIN: opencode,
          MNT_BRIDGE_DATA: data,
        },
        stdio: 'inherit',
      },
    );
    const agentExited = new Promise((resolve) => agent.once('close', resolve));
    clean = async () => {
      agent.kill();
      await agentExited;
    };
    await expect
      .poll(async () =>
        (await lstat(socket).catch(() => undefined))?.isSocket(),
      )
      .toBe(true);
    // Homebrew removes the old executable while launchd keeps the agent running.
    await rm(cellarNode);
  }
  async function hello(engine: EngineName) {
    const installed = spawn(path, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    const exited = new Promise((resolve) => installed.once('close', resolve));
    try {
      installed.stdin.write(
        encodeFrame({ type: 'hello', id: 'start', engine }),
      );
      return (await decodeFrames(installed.stdout).next()).value;
    } finally {
      installed.stdin.end();
      expect(await exited).toBe(0);
    }
  }
  expect(await hello('codex')).toMatchObject({
    type: 'hello',
    engines: { codex: { authorized: true } },
  });
  expect(await hello('opencode')).toMatchObject({
    type: 'hello',
    engines: { opencode: { version: '2.4.2' } },
  });
  const updated = opencode + '.new';
  const originalEngine = await readFile(opencode, 'utf8');
  await writeFile(
    updated,
    originalEngine.replace(
      'exec ',
      'export MNT_FIXTURE_OPENCODE_VERSION=2.4.3\nexec ',
    ),
    { mode: 0o700 },
  );
  await rename(updated, opencode);
  expect(await hello('opencode')).toMatchObject({
    type: 'hello',
    engines: { opencode: { version: '2.4.3' } },
  });
  await clean?.();
  clean = undefined;
  await expect(read(absent)).rejects.toMatchObject({ code: 'ENOENT' });
  await run('install');
  expect(await read(chrome)).toBe(original);
  await run('uninstall');
  for (const parent of [chrome, firefox])
    await expect(read(parent)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  if (mac)
    await expect(readFile(plist)).rejects.toMatchObject({ code: 'ENOENT' });
  await run('uninstall');
}, 20_000);
