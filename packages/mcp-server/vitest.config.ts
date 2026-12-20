import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'mcp-server',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'app/**/*.test.{ts,tsx}'],
  },
});
