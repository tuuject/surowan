/**
 * Pages `costs` group. English is the source catalog; `zh-CN/pages/costs.ts`
 * mirrors it key for key.
 */
export const costs = {
  overviewTitle: 'Recent spend',
  rangeLabel: 'Time range',
  ranges: {
    '24h': '24 hours',
    '7d': '7 days',
    '14d': '14 days',
    '30d': '30 days',
  },
  statTotal: 'Total spend',
  /** Ledger entries, not model calls: a replay of several model rounds is one charge. */
  statCharges: 'Charges',
  /** The bucket with the highest spend, not the most charges. */
  statPeakDay: 'Highest-spend day',
  statPeakHour: 'Highest-spend hour',
  modelCount_one: '{{count, number}} model',
  modelCount_other: '{{count, number}} models',
  charges_one: '{{count, number}} charge',
  charges_other: '{{count, number}} charges',
  otherModels_one: '{{count, number}} other model',
  otherModels_other: '{{count, number}} other models',
  noSpend: 'No spend in this range',
  summaryFailed: 'Failed to load the spend summary',
  hourlyTitle: 'Spend per hour',
  dailyTitle: 'Spend per day',
  byRoleTitle: 'By purpose',
  byModelTitle: 'By model',
  chartLabel: 'Spend from {{from}} to {{to}}, {{total}} in total',
  entriesTitle: 'Charges',
  rolePlaceholder: 'Purpose',
  columns: {
    time: 'Time',
    role: 'Purpose',
    model: 'Model',
    provider: 'Provider',
    chat: 'Chat',
    tokens: 'Input / output',
    cost: 'Cost',
    related: 'Related record',
  },
  cacheTokens: 'Cache {{value, number}}',
  relatedInvocation: 'Tool session #{{id}}',
  relatedImage: 'Image generation',
  purged: 'Purged',
  deleted: 'Deleted',
  /** The list cannot tell retention from a deleted Chat; both remove the session. */
  invocationPurged:
    "This tool session was removed, by the retention policy or because its chat's data was deleted. Its charge stays in the ledger.",
  imageDeleted: 'This image generation was deleted. Its charge stays in the ledger.',
  filteredTotal: 'Total {{value}}',
  noEntries: 'No charges recorded yet',
  noMatches: 'No charges match these filters',
};
