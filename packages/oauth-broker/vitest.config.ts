import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'oauth-broker',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
