import { defineMain } from '@storybook/react-vite/node';

export default defineMain({
  framework: '@storybook/react-vite',
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  addons: [],
  // Self-hostable: nothing leaves the machine (CLAUDE.md, principle 6).
  core: { disableTelemetry: true, enableCrashReports: false },
  typescript: { reactDocgen: 'react-docgen-typescript' },
});
