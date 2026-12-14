import { spawn, type ChildProcess } from 'node:child_process';
import { lstat, unlink } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stableExecutable } from './paths.ts';

const [path, mode] = process.argv.slice(2);
if (!path || (mode !== undefined && mode !== '--connect'))
  throw new Error('Expected the path to the bridge socket');

if (mode === '--connect') {
  const socket = createConnection({ path });
  const close = () => {
    socket.destroy();
    process.stdin.destroy();
  };
  socket.on('error', () => {
    process.stderr.write('Could not connect to the MyNeuroTranslate agent.\n');
    process.exitCode = 1;
    close();
  });
  process.stdin.on('error', close);
  process.stdout.on('error', close);
  socket.on('close', close);
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout, { end: false });
} else {
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o077)
    throw new Error('Expected a private bridge socket directory');

  const previous = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (previous) {
    if (!previous.isSocket() || previous.uid !== dir.uid)
      throw new Error('Refusing to replace an unexpected bridge socket file');
    await unlink(path);
  }

  const host = fileURLToPath(new URL('./host.ts', import.meta.url));
  const node = stableExecutable();
  const workers = new Set<ChildProcess>();
  const server = createServer({ pauseOnConnect: true }, (socket) => {
    const worker = spawn(node, [...process.execArgv, host], {
      stdio: [socket, socket, 'ignore'],
    });
    workers.add(worker);
    worker.on('error', () => socket.destroy());
    worker.on('close', () => workers.delete(worker));
    socket.destroy();
  });
  const stop = () => {
    server.close();
    for (const worker of workers) worker.kill();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  server.listen(path);
}
