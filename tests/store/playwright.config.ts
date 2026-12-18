import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'capture.spec.ts',
  outputDir: '../../.output/capture',
  workers: 1,
  use: { channel: 'chromium' },
  reporter: 'list',
});
