import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'tenant-escape',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
