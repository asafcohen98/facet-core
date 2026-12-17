import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'wrappers',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
