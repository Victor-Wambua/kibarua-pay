/**
 * The chart of accounts. Every state change that moves money posts a balanced entry. "Cash and bank" is simulated:
 * no real money moves anywhere in this project.
 */
export const ACCOUNT_NAME = {
  '1000': 'Cash and bank (simulated)',
  '1300': 'Advances to workers',
  '2100': 'Wages payable',
  '2200': 'Statutory deductions payable (illustrative)',
  '2300': 'Other recoveries',
  '5100': 'Labour cost',
} as const;

export type AccountId = keyof typeof ACCOUNT_NAME;

export const A = {
  cash: '1000',
  advances: '1300',
  wages: '2100',
  statutory: '2200',
  recoveries: '2300',
  labour: '5100',
} as const satisfies Record<string, AccountId>;
