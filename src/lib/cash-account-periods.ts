import { addDays, addYears, format, subDays } from "date-fns";
import { ISO_FORMAT, isoToDisplay, parseIsoDate } from "./dates";
import { formatAmountText, toKurus } from "./money";

// Kasa - Banka periods (Dönemler). Client-safe: the API and the browser
// both use these. Unless said otherwise, periods are sorted by `startDate`
// ascending and dates are yyyy-MM-dd. A period runs from its start date to
// its end date, both included; an account's periods never overlap, but
// there may be gaps between them.

type PeriodRange = { startDate: string; endDate: string };

/** Index of the period `date` falls in; -1 if it's in none */
export function periodIndexFor(
  periods: readonly PeriodRange[],
  date: string,
): number {
  return periods.findIndex(
    (period) => period.startDate <= date && date <= period.endDate,
  );
}

/** The period `today` falls in; null if it's in none */
export function currentPeriodOf<T extends PeriodRange>(
  periods: readonly T[],
  today: string,
): T | null {
  return periods[periodIndexFor(periods, today)] ?? null;
}

/**
 * The period the details page opens on: the current one, else the latest
 * that has started (today is in a gap or past every end), else the first
 */
export function openingPeriodOf<T extends PeriodRange>(
  periods: readonly T[],
  today: string,
): T | null {
  return (
    currentPeriodOf(periods, today) ??
    periods.findLast((period) => period.startDate <= today) ??
    periods[0] ??
    null
  );
}

function shiftIso(iso: string, shift: (date: Date) => Date): string {
  const date = parseIsoDate(iso);
  if (!date) throw new Error(`Invalid date: ${iso}`);
  return format(shift(date), ISO_FORMAT);
}

/** A new period's default end: a year after its start, minus a day */
export function defaultPeriodEnd(startDate: string): string {
  return shiftIso(startDate, (date) => subDays(addYears(date, 1), 1));
}

/** The day after a period ends: where the next one starts by default */
export function nextPeriodStart(endDate: string): string {
  return shiftIso(endDate, (date) => addDays(date, 1));
}

/** A period's name on the page: "01.01.2026 / 31.12.2026" */
export function periodTitle(period: PeriodRange): string {
  return `${isoToDisplay(period.startDate)} / ${isoToDisplay(period.endDate)}`;
}

/** "01.01.2026 – 31.12.2026", as the audit log writes it */
export function periodRangeText(startDate: string, endDate: string): string {
  return `${isoToDisplay(startDate)} – ${isoToDisplay(endDate)}`;
}

/** Whether the source's Bakiye has moved since the last devir into a period */
export function isCarryStale(
  period: { carriedFromPeriodId: number | null; carriedAmount: string | null },
  sourceBalance: string | null,
): boolean {
  if (period.carriedFromPeriodId === null || period.carriedAmount === null) {
    return false;
  }
  if (sourceBalance === null) return false;
  return toKurus(period.carriedAmount) !== toKurus(sourceBalance);
}

/**
 * "01.01.2025 – 31.12.2025: 1.250,50 TL; 01.01.2026 – 31.12.2026: -50,00 TL";
 * "—" without periods
 */
export function periodsAuditText(
  periods: readonly (PeriodRange & { openingBalance: string })[],
): string {
  return (
    periods
      .toSorted((a, b) => a.startDate.localeCompare(b.startDate))
      .map(
        (period) =>
          `${periodRangeText(period.startDate, period.endDate)}: ${formatAmountText(period.openingBalance)}`,
      )
      .join("; ") || "—"
  );
}

/**
 * The Devir box's starting pair: into the current period (`currentIndex`),
 * or into the second one when the current is the first or there's none,
 * from the period just before it. Null with fewer than two periods.
 */
export function defaultCarryPair<T extends { id: number }>(
  periods: readonly T[],
  currentIndex: number,
): { fromId: number; toId: number } | null {
  if (periods.length < 2) return null;
  const to = Math.max(currentIndex, 1);
  return { fromId: periods[to - 1].id, toId: periods[to].id };
}
