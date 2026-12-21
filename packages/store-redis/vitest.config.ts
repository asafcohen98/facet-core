import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'store-redis',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
