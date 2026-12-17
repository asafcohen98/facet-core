import preview from '../../.storybook/preview';
import { AlertFeed } from './AlertFeed';
import { FIXTURE_NOW, alertItems, hostileAlertItems } from '../fixtures';

const meta = preview.meta({
  title: 'Halvard/AlertFeed',
  component: AlertFeed,
  args: { items: alertItems, now: FIXTURE_NOW, title: 'Latest alerts' },
});

export const Default = meta.story({});
export const WithAcknowledge = meta.story({ args: { onAcknowledge: () => {} } });
/** Alert text is attacker-controlled. It must appear as plain text: no image, no script, no action. */
export const AttackerControlledText = meta.story({ args: { items: hostileAlertItems, title: 'Alerts with hostile content' } });
export const Empty = meta.story({ args: { items: [] } });
