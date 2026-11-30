import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import {
  cashAccountPeriodTable,
  cashAccountTable,
  collectionTable,
  paymentTable,
} from "@/db/schema";

/** A period with what's dated inside it, all amounts summed in Postgres */
export type PeriodBalanceRow = {
  id: number;
  cashAccountId: number;
  /** yyyy-MM-dd */
  startDate: string;
  /** yyyy-MM-dd, included */
  endDate: string;
  openingBalance: string;
  collected: string;
  paid: string;
  /** Başlangıç Bakiyesi + tahsilatlar − ödemeler dated in the period */
  balance: string;
  carriedFromPeriodId: number | null;
  carriedAmount: string | null;
};

/**
 * Every period of the given accounts (all accounts without `accountIds`),
 * ordered by account and start date. Sums use correlated subqueries, not
 * joins: joining both tables would repeat each tahsilat once per ödeme (and
 * the other way round) and inflate the sums.
 */
export async function selectPeriodBalances(
  executor: Executor,
  accountIds?: readonly number[],
): Promise<PeriodBalanceRow[]> {
  if (accountIds?.length === 0) return [];
  const where = accountIds
    ? sql`where ${inArray(cashAccountPeriodTable.cashAccountId, [...accountIds])}`
    : sql``;
  // inside the date range of period p
  const inPeriod = (table: typeof collectionTable | typeof paymentTable) =>
    sql`${table.cashAccountId} = p.cash_account_id
      and ${table.date} between p.start_date and p.end_date`;

  const { rows } = await executor.execute<PeriodBalanceRow>(sql`
    with p as (
      select ${cashAccountPeriodTable}.* from ${cashAccountPeriodTable} ${where}
    ), sums as (
      select
        p.*,
        coalesce((select sum(${collectionTable.amount}) from ${collectionTable} where ${inPeriod(collectionTable)}), 0) as collected,
        coalesce((select sum(${paymentTable.amount}) from ${paymentTable} where ${inPeriod(paymentTable)}), 0) as paid
      from p
    )
    select
      id,
      cash_account_id as "cashAccountId",
      start_date::text as "startDate",
      end_date::text as "endDate",
      opening_balance::text as "openingBalance",
      collected::numeric(14,2)::text as collected,
      paid::numeric(14,2)::text as paid,
      (opening_balance + collected - paid)::numeric(14,2)::text as balance,
      carried_from_period_id as "carriedFromPeriodId",
      carried_amount::text as "carriedAmount"
    from sums
    order by cash_account_id, start_date
  `);
  return rows;
}

/** A tahsilat's or ödeme's date is in none of its account's periods */
function outsidePeriods(table: typeof collectionTable | typeof paymentTable) {
  return sql`not exists (
    select 1 from ${cashAccountPeriodTable}
    where ${cashAccountPeriodTable.cashAccountId} = ${table.cashAccountId}
      and ${table.date} between ${cashAccountPeriodTable.startDate} and ${cashAccountPeriodTable.endDate}
  )`;
}

/**
 * Tahsilatlar and ödemeler of the account dated in none of its periods
 * (before the first, in a gap, after the last; all of them without
 * periods): they count in no Bakiye
 */
export async function selectOutsidePeriods(
  executor: Executor,
  accountId: number,
): Promise<{ collectionCount: number; paymentCount: number }> {
  // one at a time: inside a transaction they share one connection
  const collectionCount = await executor.$count(
    collectionTable,
    and(
      eq(collectionTable.cashAccountId, accountId),
      outsidePeriods(collectionTable),
    ),
  );
  const paymentCount = await executor.$count(
    paymentTable,
    and(
      eq(paymentTable.cashAccountId, accountId),
      outsidePeriods(paymentTable),
    ),
  );
  return { collectionCount, paymentCount };
}

/** Ids of the account's tahsilatlar and ödemeler dated in none of its periods */
export async function selectOutsideRecordIds(
  executor: Executor,
  accountId: number,
): Promise<{ collections: number[]; payments: number[] }> {
  const collections = await executor
    .select({ id: collectionTable.id })
    .from(collectionTable)
    .where(
      and(
        eq(collectionTable.cashAccountId, accountId),
        outsidePeriods(collectionTable),
      ),
    );
  const payments = await executor
    .select({ id: paymentTable.id })
    .from(paymentTable)
    .where(
      and(
        eq(paymentTable.cashAccountId, accountId),
        outsidePeriods(paymentTable),
      ),
    );
  return {
    collections: collections.map((row) => row.id),
    payments: payments.map((row) => row.id),
  };
}

/** The account's periods' dates and Başlangıç Bakiyesi, by date */
export async function selectPeriodsForAudit(
  executor: Executor,
  accountIds: readonly number[],
) {
  if (accountIds.length === 0) return [];
  return await executor
    .select({
      cashAccountId: cashAccountPeriodTable.cashAccountId,
      startDate: cashAccountPeriodTable.startDate,
      endDate: cashAccountPeriodTable.endDate,
      openingBalance: cashAccountPeriodTable.openingBalance,
    })
    .from(cashAccountPeriodTable)
    .where(inArray(cashAccountPeriodTable.cashAccountId, accountIds))
    .orderBy(cashAccountPeriodTable.startDate);
}

/** How many ödemeler and tahsilatlar use the account */
export function cashAccountUsage() {
  return {
    paymentCount: sql<number>`(select count(*)::int from ${paymentTable} where ${paymentTable.cashAccountId} = ${cashAccountTable.id})`,
    collectionCount: sql<number>`(select count(*)::int from ${collectionTable} where ${collectionTable.cashAccountId} = ${cashAccountTable.id})`,
  };
}

/**
 * The Kasa - Banka an ödeme or tahsilat is saved with: it must exist, and
 * be Aktif unless the record already has it (`currentId`, when editing).
 */
export async function usableCashAccount(
  executor: Executor,
  id: number,
  currentId: number | null,
): Promise<{ name: string } | { error: string }> {
  const [account] = await executor
    .select({ name: cashAccountTable.name, active: cashAccountTable.active })
    .from(cashAccountTable)
    .where(eq(cashAccountTable.id, id));
  if (!account) return { error: "Seçilen Kasa - Banka bulunamadı" };
  if (!account.active && currentId !== id) {
    return { error: "Seçilen Kasa - Banka aktif değil" };
  }
  return { name: account.name };
}

export const OUTSIDE_PERIODS_ERROR =
  "Bu tarih seçilen Kasa - Banka'nın hiçbir dönemine girmiyor";

/**
 * Whether a tahsilat or ödeme may be saved with this account and date: the
 * date must be in one of the account's periods, unless the record already
 * has both (`existing`, when editing), so a record left outside by older
 * rules can still be corrected
 */
export async function dateFitsPeriods(
  executor: Executor,
  cashAccountId: number,
  date: string,
  existing: { cashAccountId: number; date: string } | null,
): Promise<boolean> {
  if (existing?.cashAccountId === cashAccountId && existing.date === date) {
    return true;
  }
  const [row] = await executor
    .select({ id: cashAccountPeriodTable.id })
    .from(cashAccountPeriodTable)
    .where(
      and(
        eq(cashAccountPeriodTable.cashAccountId, cashAccountId),
        lte(cashAccountPeriodTable.startDate, date),
        gte(cashAccountPeriodTable.endDate, date),
      ),
    )
    .limit(1);
  return row !== undefined;
}
