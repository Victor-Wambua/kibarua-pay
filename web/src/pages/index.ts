/** Every screen, loaded in one chunk after sign-in so the first screen stays small. */
import { current } from '../lib/session.ts';
import type { Handler } from '../lib/page.ts';
import { advancesPage } from './advances.ts';
import { auditPage } from './audit.ts';
import { dashboardPage } from './dashboard.ts';
import { daysPage } from './days.ts';
import { deductionsPage } from './deductions.ts';
import { inboxPage } from './inbox.ts';
import { morePage } from './more.ts';
import { mePage } from './me.ts';
import { musterPage } from './muster.ts';
import { payslipPage } from './payslip.ts';
import { reviewPage } from './review.ts';
import { runPage } from './run.ts';
import { runsPage } from './runs.ts';
import { setupPage } from './setup.ts';

export const muster: Handler = (q) => musterPage(q);
export const days: Handler = () => daysPage();
export const advances: Handler = () => advancesPage();
export const more: Handler = () => morePage();
export const inbox: Handler = () => inboxPage();
export const dashboard: Handler = () => dashboardPage();
export const review: Handler = () => reviewPage();
export const audit: Handler = (q) => auditPage(q);
export const setup: Handler = (q) => setupPage(q);
export const runs: Handler = () => runsPage();
export const run: Handler = (_q, p) => runPage(Number(p.id));
export const deductions: Handler = () => deductionsPage();
export const payslip: Handler = (_q, p) => payslipPage(Number(p.id));
export const me: Handler = () => mePage();

/** What the first page of each role is: the thing they came to do. */
export const home: Handler = (q, p) => {
  switch (current()?.user.role) {
    case 'foreman':
      return muster(q, p);
    case 'manager':
      return inbox(q, p);
    case 'accountant':
      return runs(q, p);
    case 'worker':
      return me(q, p);
    default:
      return dashboard(q, p);
  }
};
