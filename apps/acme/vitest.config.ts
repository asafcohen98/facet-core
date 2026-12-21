import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'acme',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
