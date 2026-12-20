import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'mcp-apps',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
