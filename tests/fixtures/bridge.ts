import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export async function fakeEngine(dir: string, engine: 'codex' | 'opencode') {
  const file = resolve(dir, 'fake-' + engine);
  await writeFile(
    file,
    '#!/bin/sh\nexec ' +
      quote(process.execPath) +
      ' ' +
      quote(resolve('tests/fixtures/fake-' + engine + '.mjs')) +
      ' "$@"\n',
    { mode: 0o700 },
  );
  return file;
}
