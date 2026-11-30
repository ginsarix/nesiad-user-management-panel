# Kasa - Banka dönemleri Bitiş Tarihi Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each Kasa - Banka period a stored, required Bitiş Tarihi, and refuse tahsilatlar/ödemeler (and period edits) that would leave records outside every period.

**Architecture:** New `end_date` column filled by migration SQL. Period helpers in `src/lib/cash-account-periods.ts` switch from "next start" to the stored end. The API checks overlaps (zod), record dates (payments/collections), and orphaned records (period PATCH, under the existing account row lock).

**Tech Stack:** Next.js 16, Hono, Drizzle (Postgres), zod, react-hook-form, vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-period-end-dates-design.md`

## Global Constraints

- A period covers `start_date ≤ date ≤ end_date` (inclusive); `end_date ≥ start_date`; an account's periods never overlap; gaps allowed.
- Migration: non-last periods end the day before the next start; each account's last ends `start_date + 1 year − 1 day`.
- Turkish UI copy; English code/comments/commits. pnpm. Run tests with `pnpm test --run`.
- Every mutation keeps its `recordAudit` in the same transaction; period audit text now includes the end date.
- Release notes in `src/lib/release-notes.ts` (new version dated the push day).

## Review Focus

- A record exactly on a period's start or end date must be accepted (inclusive bounds) — Task 3 and Task 4 tests.
- An edit of a legacy record already outside every period, changing only the amount/note, must still save — Task 4 test.
- A PATCH that only renames/toggles (no `periods`) must never trigger the orphan check — Task 3 test.
- A period edit where records were already outside before (legacy) but no new ones become outside must save — Task 3 test.
- Today falling in a gap or after every end → `balance: null` on list, details and dashboard — Task 2 test.

---

### Task 1: Schema, migration, and period helpers

**Files:**
- Modify: `src/db/schema.ts` (`cashAccountPeriodTable`)
- Create: `drizzle/<generated>_cash_account_period_end_date/migration.sql` (via `pnpm db:generate`, then edit SQL)
- Modify: `src/lib/cash-account-periods.ts`, `src/lib/cash-account-periods.test.ts`
- Modify: `src/test/cash-accounts.ts`

**Interfaces:**
- Produces:
  - column `endDate: date("end_date", { mode: "string" }).notNull()`
  - `periodIndexFor(periods: readonly { startDate: string; endDate: string }[], date: string): number` — index of the period with `startDate <= date <= endDate`, else -1
  - `currentPeriodOf<T extends { startDate: string; endDate: string }>(periods, today): T | null`
  - `periodRangeText(startDate: string, endDate: string): string` → `"01.01.2026 – 31.12.2026"`
  - `defaultPeriodEnd(startDate: string): string` — start + 1 year − 1 day (yyyy-MM-dd)
  - `nextPeriodStart(endDate: string): string` — end + 1 day
  - `periodsAuditText(periods: readonly { startDate; endDate; openingBalance }[])` → `"01.01.2025 – 31.12.2025: 1.250,50 TL; …"`
  - remove `periodEndDate` (callers move to stored `endDate`)
  - test helpers: `insertTestCashAccount(name, ids, { …, startDate?, endDate? })` (default end `2099-12-31`), `insertTestPeriod(cashAccountId, startDate, openingBalance?, endDate?)` (default end: `defaultPeriodEnd(startDate)`)

- [ ] **Step 1: Write failing tests** in `cash-account-periods.test.ts`:
  - `periodIndexFor` with periods `[2025-01-01..2025-12-31, 2026-03-01..2026-12-31]`: `"2025-01-01"`→0, `"2025-12-31"`→0, `"2026-01-15"`→-1 (gap), `"2026-12-31"`→1, `"2027-01-01"`→-1, `"2024-12-31"`→-1.
  - `currentPeriodOf(periods, "2026-02-01")` → null (gap).
  - `defaultPeriodEnd("2026-01-01")` → `"2026-12-31"`; `defaultPeriodEnd("2024-02-29")` → `"2025-02-27"` (date-fns `addYears` gives 2025-02-28, minus a day).
  - `nextPeriodStart("2025-12-31")` → `"2026-01-01"`.
  - `periodRangeText("2026-01-01", "2026-12-31")` → `"01.01.2026 – 31.12.2026"`.
  - `periodsAuditText` sorted output includes `"01.01.2025 – 31.12.2025: …"`.
  - Delete the `periodEndDate` tests.
- [ ] **Step 2:** `pnpm test --run cash-account-periods` → FAIL.
- [ ] **Step 3:** Implement the helpers (date-fns `addYears`/`subDays`/`addDays`).
- [ ] **Step 4:** Add the column to `schema.ts`. `pnpm db:push` on dev (if push asks about existing rows, add the column nullable first, run the fill SQL below by hand, then make it NOT NULL), then `pnpm db:generate --name cash_account_period_end_date` and rewrite the generated SQL to:

```sql
ALTER TABLE "cash_account_period" ADD COLUMN "end_date" date;--> statement-breakpoint
UPDATE "cash_account_period" AS p SET "end_date" = COALESCE(
  (SELECT min(n."start_date") - 1 FROM "cash_account_period" n
    WHERE n."cash_account_id" = p."cash_account_id" AND n."start_date" > p."start_date"),
  (p."start_date" + interval '1 year' - interval '1 day')::date
);--> statement-breakpoint
ALTER TABLE "cash_account_period" ALTER COLUMN "end_date" SET NOT NULL;
```

  Verify on dev: `select cash_account_id, start_date, end_date from cash_account_period order by 1,2` looks right.
- [ ] **Step 5:** Update `src/test/cash-accounts.ts` helpers per Interfaces.
- [ ] **Step 6:** `pnpm test --run cash-account-periods` → PASS; `pnpm exec tsc --noEmit` lists the call sites Tasks 2–5 fix (expected).
- [ ] **Step 7: Commit** `feat: store an end date on Kasa - Banka periods` (schema, migration, helpers, test helpers).

### Task 2: Balances and reads use the stored end

**Files:**
- Modify: `src/app/api/[[...route]]/cash-account-queries.ts`, `cash-accounts.ts` (GET list/details), `dashboard.ts` if it reads periods
- Modify: `src/lib/fetches/cash-account.ts` types if declared by hand
- Test: `src/app/api/[[...route]]/cash-accounts.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces:
  - `PeriodBalanceRow` loses `nextStartDate`, gains `endDate: string`.
  - `selectOutsidePeriods(executor, accountId): Promise<{ collectionCount: number; paymentCount: number }>` — records of the account in no period (before, gap, after; or all when the account has none).
  - GET list items' `periods: { id, startDate, endDate, balance }[]`; details' `periods[]` carry `endDate` straight from the row.

- [ ] **Step 1: Failing tests** in `cash-accounts.test.ts` (Bakiye describe):
  - a record dated after the last period's end counts in no Bakiye and in `outside.collectionCount`/`paymentCount`;
  - a record in a gap between two periods is the same;
  - records on the exact start and end dates count in that period;
  - an account whose only period ended yesterday has `balance: null` in GET list and details.
  - Update existing tests that read `nextStartDate`/`outside.before`.
- [ ] **Step 2:** `pnpm test --run cash-accounts` → FAIL.
- [ ] **Step 3:** In `selectPeriodBalances` drop the `lead()` CTE; `inPeriod` becomes `date >= p.start_date and date <= p.end_date`; select `end_date::text as "endDate"`. Rewrite `selectOutsidePeriods` as two `$count`s with `not exists (select 1 from cash_account_period p where p.cash_account_id = … and date between p.start_date and p.end_date)`.
- [ ] **Step 4:** PASS; commit `feat: compute period balances from the stored end date`.

### Task 3: Period writes — end date, overlaps, orphan check

**Files:**
- Modify: `src/lib/zod-schemas/cash-account.ts` (+ `.test.ts`)
- Modify: `src/app/api/[[...route]]/cash-account-period-writes.ts`, `cash-accounts.ts` (POST/PATCH, `describeAccount`, `selectPeriodsForAudit` adds `endDate`)
- Test: `src/app/api/[[...route]]/cash-accounts.test.ts`

**Interfaces:**
- Produces:
  - API period: `{ id?, startDate, endDate, openingBalance }`; form row: `{ id?, startDate, endDate, openingBalance }` (gg.aa.yyyy).
  - Messages: `END_BEFORE_START_MESSAGE = "Bitiş tarihi başlangıçtan önce olamaz"` (path `[i, "endDate"]`), `OVERLAPPING_PERIODS_MESSAGE = "Dönemler çakışamaz"` (path `[i, "startDate"]` on the later-starting of each overlapping pair). Replaces `DUPLICATE_PERIOD_MESSAGE`/`refineDistinctStarts` (equal starts overlap).
  - `replacePeriods(...)` returns `{ before, after } | "unknown period" | { orphaned: { collectionCount: number; paymentCount: number } }`.
  - PATCH answers orphaned with 409 `{ error: "Bu değişiklikle {n} tahsilat ve {m} ödeme hiçbir döneme girmeyecek. Önce kayıtların tarihini veya hesabını değiştirin.", field: "periods" }` (drop the zero part, same style as `hasRecordsError`), and the transaction rolls back (throw/return before commit).
  - `cashAccountToApi` sends `endDate` (iso).

- [ ] **Step 1: Failing tests:**
  - zod: end before start → `END_BEFORE_START_MESSAGE` at `periods.0.endDate`; `[2025-01-01..2025-12-31, 2025-12-31..2026-12-31]` → overlap at `periods.1.startDate`; touching `[..2025-12-31, 2026-01-01..]` OK; gap OK; same start → overlap.
  - route: POST/PATCH store and audit end dates (`"01.01.2026 – 31.12.2026: …"`);
  - PATCH shortening a period so an existing tahsilat falls outside → 409 with the count, periods unchanged in DB, no audit row;
  - PATCH when a legacy record was already outside and stays outside → 200;
  - PATCH without `periods` on an account with outside records → 200.
  - Update existing period tests to send `endDate`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement. Orphan check in `replacePeriods`: collect ids of the account's tahsilatlar and ödemeler in no period before writing and after writing (same `not exists` predicate as Task 2, factored as one helper in `cash-account-queries.ts`, e.g. `outsideRecordIds(executor, accountId): Promise<{ collections: number[]; payments: number[] }>`); new ids after vs before → orphaned. The PATCH handler turns it into a thrown error caught outside `db.transaction` so the writes roll back.
- [ ] **Step 4:** PASS; commit `feat: refuse overlapping periods and period edits that strand records`.

### Task 4: Tahsilat and ödeme dates must be in a period

**Files:**
- Modify: `src/app/api/[[...route]]/cash-account-queries.ts`, `payments.ts`, `collections.ts`
- Test: `payments.test.ts`, `collections.test.ts`

**Interfaces:**
- Produces: `dateInPeriod(executor, cashAccountId: number, date: string): Promise<boolean>` (one `exists` query). Error message `OUTSIDE_PERIODS_ERROR = "Bu tarih seçilen Kasa - Banka'nın hiçbir dönemine girmiyor"`, field `"date"`.

- [ ] **Step 1: Failing tests** (both files): account with one period `2026-01-01..2026-06-30`:
  - create dated `2025-12-31` → 400, `field: "date"`; dated `2026-07-01` → 400; dated `2026-01-01` and `2026-06-30` → 201;
  - edit moving a record's date outside → 400; edit moving it to another account whose periods don't cover it → 400;
  - a record inserted directly outside (legacy), edited changing only the amount → 200.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** In `resolveReferences` (payments) and the collections equivalent, after `usableCashAccount`: skip when `existing && existing.date === values.date && existing.cashAccountId === values.cashAccountId`; otherwise throw the existing error class with `OUTSIDE_PERIODS_ERROR`, `"date"`. Check the existing tests' fixtures still fit (default test period `2000-01-01..2099-12-31`).
- [ ] **Step 4:** PASS; commit `feat: refuse tahsilatlar and ödemeler dated outside their account's periods`.

### Task 5: UI — Bitiş Tarihi inputs, tabs, notice, record forms

**Files:**
- Modify: `src/app/(panel)/cash-accounts/_components/periods-editor.tsx`, `cash-account-form.tsx`
- Modify: `src/app/(panel)/cash-accounts/[id]/period-tabs.tsx`, `outside-periods-notice.tsx`, `page.tsx`
- Modify: `src/components/cash-account-section.tsx`

- [ ] **Step 1:** `PeriodsEditor`: columns Başlangıç Tarihi * | Bitiş Tarihi * | Başlangıç Bakiyesi | remove (`DatePickerInput allowFuture`). "Dönem ekle" appends `startDate = nextPeriodStart(last end)` and `endDate = defaultPeriodEnd(that start)` in gg.aa.yyyy when the last row has a valid end, else empty strings. Form defaults map `endDate` with `isoToDisplay`.
- [ ] **Step 2:** `period-tabs.tsx` uses `periodRangeText(period.startDate, period.endDate)`; `page.tsx` already uses `period.endDate`.
- [ ] **Step 3:** `OutsidePeriodsNotice`: shows when `collectionCount + paymentCount > 0`: "{n} kayıt hesabın hiçbir dönemine girmiyor; bakiyelere sayılmaz." with links `/collections?cashAccount={id}` and `/payments?cashAccount={id}` (counts in parentheses).
- [ ] **Step 4:** `CashAccountSection`: the "outside" case becomes a destructive-colored error line "Bu tarih hesabın hiçbir dönemine girmiyor; kaydedilemez." (the API refuses it; the form maps the API's `field: "date"` error onto the date input — check both forms already map `field` generically, else add it).
- [ ] **Step 5:** `pnpm exec tsc --noEmit`, `pnpm lint`, `pnpm test --run` all pass. Click through in dev (see the test-panel-in-dev memory): create an account with two periods, check defaults of a new row, an overlap error, a refused tahsilat outside, the orphan 409 on the edit page, tab ranges.
- [ ] **Step 6:** Commit `feat: edit period end dates and show them on the Kasa - Banka pages`.

### Task 6: Release notes and docs

**Files:**
- Modify: `src/lib/release-notes.ts`, `CLAUDE.md` (Kasa - Banka dönemleri paragraph), memory `cash-account-decisions.md`

- [ ] **Step 1:** New version dated the push day: Yeni — "Kasa - Banka dönemlerine Bitiş Tarihi eklendi." Değiştirildi — "Tahsilat ve ödeme tarihi seçilen Kasa - Banka'nın bir dönemine girmiyorsa kayıt kaydedilmez." Değiştirildi — "Kasa - Banka dönemleri çakışamaz; kayıtları dönem dışında bırakacak dönem değişiklikleri kaydedilmez." `pnpm test --run release-notes` passes.
- [ ] **Step 2:** Rewrite the CLAUDE.md dönemler notes: stored inclusive end, no overlaps, gaps allowed, current = period containing today, records must fall in a period (legacy unchanged records excepted), period edits refused when they'd strand records, migration rule. Update the memory file likewise.
- [ ] **Step 3:** Commit `docs: describe period end dates`. In the PR/summary, flag the migration (NOT NULL column added with fill SQL) per CLAUDE.md.
