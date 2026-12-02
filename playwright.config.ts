import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 2,
  globalSetup: './tests/e2e/setup.ts',
});
