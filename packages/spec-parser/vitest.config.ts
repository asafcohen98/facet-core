import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'spec-parser',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
