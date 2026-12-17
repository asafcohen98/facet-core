import preview from '../../.storybook/preview';
import { HostsTable } from './HostsTable';
import { FIXTURE_NOW, hostRows } from '../fixtures';

const meta = preview.meta({
  title: 'Halvard/HostsTable',
  component: HostsTable,
  args: { rows: hostRows, now: FIXTURE_NOW, title: 'Devices', description: 'Every device running the Halvard agent.' },
});

export const Default = meta.story({});
export const WithActions = meta.story({ args: { onContain: () => {}, onRelease: () => {} } });
export const Loading = meta.story({ args: { loading: true } });
export const Empty = meta.story({ args: { rows: [] } });
