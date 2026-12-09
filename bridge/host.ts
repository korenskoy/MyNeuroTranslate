import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stdin, stdout } from 'node:process';
import {
  engineNames,
  isNativeRequest,
  type EngineName,
  type EngineInfo,
  type Hello,
  type NativeResponse,
} from '../lib/messaging/native.ts';
import { normalizeError, ProviderError } from '../lib/providers/errors.ts';
import { Codex } from './codex.ts';
import { decodeFrames, encodeResponse } from './framing.ts';
import { OpenCode } from './opencode.ts';
import { appData } from './paths.ts';
import { debug, type Engine } from './process.ts';

const version = '0.1.1';
const home = homedir();
const data = process.env.MNT_BRIDGE_DATA || appData();
await mkdir(data, { recursive: true, mode: 0o700 });
const run = await mkdtemp(join(data, 'run-'));
const engines: Record<EngineName, Engine> = {
  codex: new Codex({
    file: process.env.MNT_CODEX_BIN ?? 'codex',
    dir: run,
    home: join(data, 'codex-home'),
    authHome: process.env.CODEX_HOME || join(home, '.codex'),
    version,
  }),
  opencode: new OpenCode({
    file: process.env.MNT_OPENCODE_BIN ?? 'opencode',
    dir: run,
    tmp: join(
      data,
      process.platform === 'darwin' ? 'opencode-runtime' : 'opencode-tmp',
    ),
    userHome: home,
  }),
};
const active = new Map<string, AbortController>();
const queues: Partial<Record<EngineName, Promise<void>>> = {};
const work = new Set<Promise<void>>();
let closing = false;
let writing = Promise.resolve();
let children: Promise<unknown> = Promise.resolve();

function send(message: NativeResponse) {
  if (closing) return;
  const frames = Array.from(encodeResponse(message));
  writing = writing
    .then(async () => {
      for (const frame of frames) {
        if (closing) return;
        if (!stdout.write(frame)) await once(stdout, 'drain');
      }
    })
    .catch(shutdown);
}

function fail(id: string, reason: unknown, signal?: AbortSignal) {
  const { code } = normalizeError(reason, signal);
  debug('Request failed: ' + code);
  send({ type: 'error', id, code, message: code });
}

function shutdown() {
  if (closing) return;
  closing = true;
  for (const controller of active.values()) controller.abort();
  children = Promise.allSettled(
    Object.values(engines).map((engine) => engine.close()),
  );
  stdin.destroy();
}

async function hello(id: string, engine?: EngineName) {
  const result: Hello = { type: 'hello', id, version, engines: {} };
  await Promise.all(
    (engine ? [engine] : engineNames).map(async (name) => {
      let info: EngineInfo;
      try {
        info = { ...(await engines[name].info()) };
      } catch (error) {
        const { code } = normalizeError(error);
        debug(name + ' initialization failed: ' + code);
        info = {
          found: code !== 'engine_missing',
          authorized: false,
          models: [],
          error: code,
        };
      }
      result.engines[name] = info;
    }),
  );
  try {
    send(result);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    for (const engine of engineNames) {
      const info = result.engines[engine];
      if (!info) continue;
      for (const model of info.models)
        send({ type: 'model', id, engine, model });
      info.models = [];
    }
    send(result);
  }
}

function track(task: Promise<void>) {
  work.add(task);
  void task.then(() => work.delete(task));
}

stdout.on('error', shutdown);
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
try {
  for await (const value of decodeFrames(stdin)) {
    if (!isNativeRequest(value)) {
      const id = (value as { id?: unknown } | null)?.id;
      if (typeof id === 'string' && id.length <= 128)
        fail(id, new ProviderError('bad_output'));
      continue;
    }
    if (value.type === 'hello') {
      track(
        hello(value.id, value.engine).catch((error) => fail(value.id, error)),
      );
    } else if (value.type === 'cancel') {
      active.get(value.id)?.abort();
    } else if (!active.has(value.id)) {
      const controller = new AbortController();
      active.set(value.id, controller);
      const task = (queues[value.engine] ?? Promise.resolve()).then(
        async () => {
          const signal = AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(180_000),
          ]);
          try {
            signal.throwIfAborted();
            const usage = await engines[value.engine].translate(
              value,
              (text) => send({ type: 'delta', id: value.id, text }),
              signal,
            );
            signal.throwIfAborted();
            send({ type: 'done', id: value.id, usage });
          } catch (error) {
            fail(value.id, error, controller.signal);
          } finally {
            active.delete(value.id);
          }
        },
      );
      queues[value.engine] = task;
      track(task);
    }
  }
} catch {
  debug('Invalid native messaging frame');
} finally {
  shutdown();
  await Promise.allSettled([...work, children]);
  await rm(run, { recursive: true, force: true });
}
