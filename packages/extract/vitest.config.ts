import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'extract',
    include: ['src/**/*.test.{ts,tsx}'],
    testTimeout: 60_000,
  },
});
