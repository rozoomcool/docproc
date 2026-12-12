import { defineConfig } from '@playwright/test';
process.env.DOCPROC_TEST_DIR ||= process.cwd() + '/.venv/e2e-' + Date.now();
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.js',
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: 'http://127.0.0.1:18731',
    viewport: { width: 1600, height: 960 },
    launchOptions: { executablePath: process.env.CHROMIUM || undefined },
  },
  webServer: [
    {
      command: '.venv/bin/python run.py --no-browser --port 18731 --server',
      url: 'http://127.0.0.1:18731/api/config',
      env: {
        DATA_DIR: process.env.DOCPROC_TEST_DIR,
        TEST_USERS: '12',
        SUPABASE_URL: '',
        AI_KEY: '',
        AI_URL: 'http://127.0.0.1:11434/v1',
        AI_MODEL: 'qwen3:8b',
        AI_HOSTS: '',
      },
    },
    {
      command: '.venv/bin/python run.py --no-browser --port 18732',
      url: 'http://127.0.0.1:18732/api/config',
      env: { DATA_DIR: process.cwd() + '/.venv/local-' + Date.now(), SERVER: '0' },
    },
  ],
});
