import preview from '../../.storybook/preview';
import { ActionButton } from './ActionButton';

const meta = preview.meta({
  title: 'Halvard/ActionButton',
  component: ActionButton,
  args: { label: 'Isolate host', tone: 'danger', onTrigger: () => {} },
});

export const Danger = meta.story({});
export const WithConfirmation = meta.story({
  args: { confirmMessage: 'Everyone using this host loses network access immediately. You can release it later.' },
});
export const Primary = meta.story({ args: { label: 'Resolve alert', tone: 'primary' } });
export const Busy = meta.story({ args: { busy: true } });
export const Disabled = meta.story({ args: { disabled: true, disabledReason: 'Needs approval from your security lead' } });
