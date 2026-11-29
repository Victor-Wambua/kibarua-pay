/**
 * A stand-in for a bulk mobile-money payout. It sends nothing anywhere: it decides, deterministically, what a real
 * bulk payment might have answered, so the rest of the system can be shown handling a rejected line. The rules are
 * written down here and in the README, and the demo labels every result "simulated".
 *
 *  - a number whose last three digits are 000 is treated as not registered (rejected, `unregistered_number`);
 *  - an amount over KES 150,000 is treated as over the per-payment limit (rejected, `over_limit`);
 *  - anything else is paid, with a reference that is a function of the payout and the attempt.
 */
export interface SimulatedResult {
  outcome: 'paid' | 'rejected';
  reasonCode: string;
  reason: string;
  simRef: string;
}

export const SIMULATOR_LIMIT_KES = 150_000;

export function simulateTransfer(input: {
  payoutId: number;
  attempt: number;
  amountKes: number;
  phoneMasked: string;
}): SimulatedResult {
  if (input.phoneMasked.endsWith('000'))
    return {
      outcome: 'rejected',
      reasonCode: 'unregistered_number',
      reason:
        'The number is not registered for mobile money (simulated). Check it with the worker, fix it, then retry.',
      simRef: '',
    };
  if (input.amountKes > SIMULATOR_LIMIT_KES)
    return {
      outcome: 'rejected',
      reasonCode: 'over_limit',
      reason: 'The amount is over the per-payment limit (simulated).',
      simRef: '',
    };
  return {
    outcome: 'paid',
    reasonCode: '',
    reason: '',
    simRef: `SIM${String(input.payoutId).padStart(5, '0')}${input.attempt}`,
  };
}
