import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'mapper',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
