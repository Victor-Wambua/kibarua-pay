/**
 * What the sign-in page shows. It lives apart from the server seed so that the first screen does not pull the
 * database engine's code with it. tests/seed.test.ts checks these lists against the seed.
 */
export const DEMO_PIN = '246810';

export const DEMO_STAFF = [
  { username: 'owner', name: 'Grace Wanjiru', role: 'owner' },
  { username: 'foreman', name: 'Peter Otieno', role: 'foreman' },
  { username: 'foreman2', name: 'Mary Chebet', role: 'foreman' },
  { username: 'manager', name: 'Samuel Kimani', role: 'manager' },
  { username: 'accountant', name: 'Ann Njeri', role: 'accountant' },
  { username: 'auditor', name: 'David Mutua', role: 'auditor' },
] as const;

/** Invented workers to sign in as. The numbers are invented too. */
export const DEMO_WORKERS = [
  { no: 'W1004', name: 'Kiptoo', phone: '0700000104', note: 'Mason. Has a payslip to read.' },
  {
    no: 'W1010',
    name: 'Wanjiku',
    phone: '0700000110',
    note: 'Helper. A dispute was upheld for her.',
  },
  {
    no: 'W1019',
    name: 'Wekesa',
    phone: '0700000119',
    note: 'Helper. One day this week, and a deduction.',
  },
] as const;
