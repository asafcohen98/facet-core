import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'store-postgres',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
