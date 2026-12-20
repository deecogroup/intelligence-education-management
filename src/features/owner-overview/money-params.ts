// Owner business performance, money section (issue #156): the URL state. The generic part (branch, month, hide) lives in
// `params.ts` since #157 and is shared with the students section; these are the money section's names for it, unchanged.
import { lastMonthOf, OVERVIEW_TREND_MONTHS, overviewMonths, overviewPickerMonths, overviewQuery, parseOverviewParams, sameMonthLastYearOf, type OverviewParams } from "./params";

export { lastMonthOf, OVERVIEW_TREND_MONTHS, sameMonthLastYearOf };

export type MoneyParams = OverviewParams;
export const moneyPickerMonths = overviewPickerMonths;
export const moneyMonths = overviewMonths;
export const parseMoneyParams = parseOverviewParams;

export const MONEY_PAGE = "/staff/overview/money";

/** `?branch=&month=` plus `hide=` when set; empty values left out. */
export const moneyQuery = overviewQuery;
