import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['server/src/**/*.test.ts'],
          exclude: ['playground/**'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['playground/e2e/**/*.test.ts'],
          environment: 'node',
          // Threads, not forks: the fixture boots Strapi in-process and the
          // forked worker does not survive its teardown (Channel closed).
          pool: 'threads',
          testTimeout: 240000,
          hookTimeout: 240000,
          sequence: { shuffle: false },
        },
      },
    ],
  },
});
