import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'real-targets',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
