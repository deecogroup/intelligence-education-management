// Pure and import-free: the transfer form (client) uses it.

/**
 * The balances a transfer leaves (what the database returns as `from_balance_vnd` and
 * `to_balance_vnd`), worked out before the call for the form's preview:
 * - to: new agreed price - carried (> 0 the student pays; < 0 a credit on the new enrolment, to
 *   refund through #121);
 * - from: due - released - (paid now - carried) (defaults row 123; != 0 needs a confirmation).
 * `dueVnd` and `paidVnd` are the old enrolment's now (app_tuition_breakdown); null due = no price.
 */
export function transferBalances(input: {
  dueVnd: number | null;
  paidVnd: number;
  releasedVnd: number;
  carriedVnd: number;
  newPriceVnd: number | null;
}): { fromBalanceVnd: number | null; toBalanceVnd: number | null } {
  return {
    fromBalanceVnd: input.dueVnd === null ? null : input.dueVnd - input.releasedVnd - (input.paidVnd - input.carriedVnd),
    toBalanceVnd: input.newPriceVnd === null ? null : input.newPriceVnd - input.carriedVnd,
  };
}
