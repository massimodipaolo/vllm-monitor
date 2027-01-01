import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    env: { TZ: 'UTC' },
    coverage: {
      provider: 'v8',
      // The summary in the terminal, coverage/index.html to browse, coverage/lcov.info for other tools.
      reporter: ['text', 'html', 'lcov'],
      // Also the files no test loads.
      include: ['src/**/*.{ts,tsx}'],
      // The limits only go up: a run with better coverage raises them here, in whole percents.
      thresholds: { statements: 96, branches: 87, functions: 95, lines: 99, autoUpdate: Math.floor },
    },
  },
});
