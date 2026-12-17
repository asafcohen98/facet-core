import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'demo-vendor-ui',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
