import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { ProviderError } from '../lib/providers/errors.ts';
import type { EngineInfo, NativeTranslation } from '../lib/messaging/native.ts';
import type { Usage } from '../lib/providers/types.ts';

export interface Engine {
  info(): Promise<EngineInfo>;
  translate(
    request: NativeTranslation,
    delta: (text: string) => void,
    signal: AbortSignal,
  ): Promise<Usage | undefined>;
  close(): Promise<void> | undefined;
}

export function debug(message: string) {
  if (process.env.MNT_BRIDGE_DEBUG === '1')
    process.stderr.write(message + '\n');
}

export function processEnv(run: string) {
  const env: NodeJS.ProcessEnv = {
    HOME: run,
    TMPDIR: run,
    PATH: process.env.PATH,
    LANG: process.env.LANG,
  };
  for (const name of ['SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'])
    if (process.env[name]) env[name] = process.env[name];
  return env;
}

export function launch(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const child = spawn(file, args, {
    cwd,
    env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const dead = new AbortController();
  let failure = new ProviderError('server');
  const closed = new Promise<void>((resolve) => {
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT')
        failure = new ProviderError('engine_missing');
      dead.abort(failure);
    });
    child.once('close', () => {
      dead.abort(failure);
      resolve();
    });
  });
  child.once('exit', () => dead.abort(failure));
  child.stdin.on('error', () => dead.abort(failure));
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  return {
    child,
    lines,
    closed,
    cwd,
    signal: dead.signal,
    stop() {
      dead.abort(failure);
      if (!child.pid) return;
      // Stop descendants too, including tools spawned before detection.
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH')
          debug('Could not stop engine process group');
      }
    },
  };
}

export function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
