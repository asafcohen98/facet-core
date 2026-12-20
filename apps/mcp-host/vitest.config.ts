import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'mcp-host',
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
