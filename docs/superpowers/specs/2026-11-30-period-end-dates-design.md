# Kasa - Banka dönemleri: Bitiş Tarihi

## Why

Staff want each Kasa - Banka period (dönem) to have an explicit end date
(Bitiş Tarihi) instead of running until the next one starts, and want
tahsilatlar and ödemeler dated outside the selected account's periods to be
refused rather than only warned about.

## Goals

- `cash_account_period.end_date`: a required `date`, Bitiş Tarihi, inclusive.
- A period covers `start_date ≤ date ≤ end_date`. End ≥ start.
- Periods of one account never overlap. Gaps are allowed.
- A tahsilat or ödeme is refused (API 400 with a Turkish message; the form
  shows it under the date) when its date is in none of its Kasa - Banka's
  periods.
  - Exception: editing a record whose date and Kasa - Banka are both
    unchanged still saves even if it's outside (legacy records, like the
    Pasif-account rule).
- Saving an account's periods is refused (409, with the counts and links)
  when it would leave saved tahsilatlar/ödemeler outside every period that
  were inside one before. Records already outside before the save don't
  block it.

## Non-goals

- No automatic period creation or roll-over; Devir stays manual.
- No change to how Bakiye is computed beyond using the stored end date.

## Migration (production data)

Adds a NOT NULL column to a table with rows. The migration adds it nullable,
fills it, then sets NOT NULL:

- every period but an account's last: the day before the next period's
  start (exactly the range it covers today, so no balance changes);
- each account's last period: one year after its start, minus a day
  (01.01.2026 → 31.12.2026).

Records dated after the new last end date (if any) will appear as outside
periods; they aren't changed.

## Design

- Schema: `endDate: date("end_date", { mode: "string" }).notNull()`.
- `src/lib/cash-account-periods.ts`: `periodIndexFor` finds the period whose
  range contains the date (-1 if none); `currentPeriodOf` = the period
  containing today (null → Bakiye "—"); `periodEndDate`/`periodRangeText`
  use the stored end; `periodsAuditText` includes the end date.
- Zod schemas (API + form): each row gets `endDate`; refine end ≥ start and
  no overlaps (replacing the distinct-starts check, which overlap covers).
- `selectPeriodBalances` uses `end_date` instead of `lead()`.
  `selectOutsidePeriods` returns records in no period (before, in a gap,
  after), and the details page notice says so.
- `replacePeriods`: still under the account row lock; after writing, compare
  outside-record ids before vs after and roll back with 409 if new ones
  appear.
- Payments/collections create/update: after `usableCashAccount`, check the
  date falls in one of that account's periods (one SQL `exists`), with the
  unchanged-record exception.
- Form: Dönemler rows get a Bitiş Tarihi input. A new row defaults its
  start to the day after the previous row's end and its end to one year
  after that minus a day (builder's call; staff can change them).
  `CashAccountSection` turns its "before every period" warning into the
  error shown for a date outside every period.
- Devir: unchanged (source must start before target).
- Release notes: Yeni (Bitiş Tarihi), Değiştirildi (dates outside periods
  are refused).
- Docs: update CLAUDE.md's Kasa - Banka dönemleri notes and the
  cash-account-decisions memory.

## Approaches

Only one fits: a stored column with checks in the API under the existing
account lock. A Postgres exclusion constraint for overlaps was considered,
but it needs `btree_gist`, and overlap/coverage errors must be friendly
Turkish messages anyway, so the API check (already the pattern for start
dates) is kept.

## Decided by the user (2026-11-30)

- Period edits that would orphan records: refuse.
- Migration's last-period end: start + 1 year − 1 day.

## My calls

- Gaps allowed; overlaps refused; today in a gap → no current Bakiye.
- Unchanged legacy records outside periods can still be edited.
- New row defaults in the form.
