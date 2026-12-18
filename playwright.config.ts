import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './.output/playwright',
  forbidOnly: !!process.env.CI,
  workers: 1,
  expect: { timeout: 8_000 },
  reporter: 'list',
});
