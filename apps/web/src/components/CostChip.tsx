import type { Cost } from '../lib/api';

const LABEL: Record<Cost, string> = { free: 'Free', free_key: 'Free tier', paid: 'Paid' };
export function CostChip({ cost }: { cost: Cost }) {
  return <span className={`chip chip-${cost === 'free' ? 'free' : cost === 'free_key' ? 'free' : 'paid'}`}>{LABEL[cost]}</span>;
}
