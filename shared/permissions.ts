export const ROLES = ['owner', 'foreman', 'manager', 'accountant', 'auditor', 'worker'] as const;
export type Role = (typeof ROLES)[number];

/**
 * What each role may do. The server checks these on every route (`perm`) and again inside the domain code; the
 * web app only reads the same table to decide what to show. Scope limits (a foreman sees only their own site, a
 * worker only their own record) live in `server/domain/scope.ts`.
 *
 * Separation of duties is not here: "the person who recorded it cannot confirm it" and "the person who prepared a
 * run cannot approve it" are checked against identities, in the domain code and again by the database.
 */
export const PERMISSIONS = {
  'setup.manage': ['owner'],
  'worker.phone': ['owner', 'manager', 'accountant'],
  'data.view': ['owner', 'manager', 'accountant', 'auditor'],
  'site.view': ['foreman'],
  'muster.record': ['foreman', 'manager'],
  'muster.confirm': ['manager'],
  'correction.request': ['foreman', 'manager'],
  'correction.decide': ['manager'],
  'advance.request': ['foreman', 'manager'],
  'advance.decide': ['manager'],
  'deduction.propose': ['accountant', 'manager'],
  'deduction.decide': ['manager'],
  'run.prepare': ['accountant', 'manager'],
  'run.approve': ['accountant', 'manager'],
  'run.reverse': ['manager'],
  'payout.run': ['accountant'],
  'dispute.resolve': ['manager'],
  'review.decide': ['manager'],
  'review.view': ['manager', 'auditor'],
  'audit.view': ['owner', 'manager', 'auditor'],
  'worker.self': ['worker'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Employer',
  foreman: 'Foreman',
  manager: 'Site manager',
  accountant: 'Accountant',
  auditor: 'Auditor',
  worker: 'Worker',
};
