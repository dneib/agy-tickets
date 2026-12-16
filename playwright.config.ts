import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  reporter: 'list',
  use: {
    viewport: { width: 1920, height: 1080 },
  },
  projects: [
    {
      name: 'chromium',
    },
    {
      name: 'watch',
      use: {
        headless: false,
        launchOptions: {
          slowMo: 1000,
        },
      },
    },
  ],
});
