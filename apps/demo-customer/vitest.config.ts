import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'demo-customer',
    environment: 'happy-dom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
