import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'billing-api',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
