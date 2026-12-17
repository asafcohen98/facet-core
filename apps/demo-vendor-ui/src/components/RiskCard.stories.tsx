import preview from '../../.storybook/preview';
import { RiskCard } from './RiskCard';

const meta = preview.meta({
  title: 'Halvard/RiskCard',
  component: RiskCard,
  args: { name: 'acme-sql-01', score: 88, caption: 'Windows Server 2019', trend: 'up' },
});

export const Critical = meta.story({});
export const Low = meta.story({ args: { name: 'acme-mac-0007', score: 12, caption: 'macOS 15 Sequoia', trend: 'flat' } });
export const WithInvestigate = meta.story({ args: { onInvestigate: () => {} } });
