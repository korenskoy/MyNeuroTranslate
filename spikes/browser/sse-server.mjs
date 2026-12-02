import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const events = 10;
export const interval = 10_000;

export function createProbeServer() {
  return createServer(async (request, response) => {
    if (request.url !== '/sse') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(
        '<!doctype html><title>Phase 0 probe</title><p>Local fixture</p>',
      );
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache',
    });
    const abort = new AbortController();
    response.on('close', () => abort.abort());
    try {
      for (let index = 1; index <= events; index++) {
        if (index > 1)
          await delay(interval, undefined, { signal: abort.signal });
        response.write(`data: ${index}\n\n`);
      }
      response.end();
    } catch (error) {
      if (!abort.signal.aborted) response.destroy(error);
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.argv[2] ?? 8787);
  createProbeServer().listen(port, '127.0.0.1', () =>
    console.log(`http://127.0.0.1:${port}`),
  );
}
