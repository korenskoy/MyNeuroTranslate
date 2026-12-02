import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { build } from 'vite';

export default async function setup() {
  await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: '.spikes-tmp/phase-3-fixtures',
      lib: {
        entry: resolve('tests/fixtures/pages/react-app.mjs'),
        formats: ['es'],
        fileName: () => 'react-app.js',
      },
    },
  });
  const wxt = resolve('node_modules/wxt/bin/wxt.mjs');
  for (const mode of ['production', 'e2e', 'local-e2e']) {
    execFileSync(process.execPath, [wxt, 'build', '--mode', mode], {
      stdio: 'inherit',
    });
  }
  for (const mode of ['production', 'native-e2e'])
    execFileSync(
      process.execPath,
      [wxt, 'build', '-c', 'spikes/browser/wxt.config.ts', '--mode', mode],
      { stdio: 'inherit' },
    );
}
