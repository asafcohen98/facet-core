// How an audit outcome reads in the console: the badge colour and its words.
export const outcomeVariant = (o: string) =>
  o === 'updated' ? 'approval' : o === 'executed' || o === 'rendered' || o === 'approved' ? 'allow' : o === 'pending_approval' ? 'approval' : o === 'blocked' || o === 'refused' || o === 'failed' || o === 'unavailable' ? 'deny' : 'mono';
export const outcomeLabel: Record<string, string> = {
  executed: 'allow', approved: 'approved', rendered: 'rendered', pending_approval: 'pending approval', blocked: 'denied', refused: 'denied',
  failed: 'failed', unavailable: 'denied', rejected: 'rejected', updated: 'manifest changed', viewed: 'viewed by admin',
};
