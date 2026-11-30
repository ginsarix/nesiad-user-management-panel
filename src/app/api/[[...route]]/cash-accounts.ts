import { zValidator } from "@hono/zod-validator";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import {
  cashAccountPeriodTable,
  cashAccountTable,
  collectionTable,
  paymentTable,
} from "@/db/schema";
import { recordAudit } from "@/lib/audit";
import {
  type AuditSpec,
  change,
  describeFields,
  diffFields,
  formatAudit,
} from "@/lib/audit-diff";
import {
  currentPeriodOf,
  openingPeriodOf,
  periodsAuditText,
} from "@/lib/cash-account-periods";
import { isoToDisplay, todayInIstanbul } from "@/lib/dates";
import { formatAmountText } from "@/lib/money";
import { compareTr } from "@/lib/turkish";
import {
  carryOverSchema,
  cashAccountCreateSchema,
  cashAccountUpdateSchema,
} from "@/lib/zod-schemas/cash-account";
import { periodsOfAccount, replacePeriods } from "./cash-account-period-writes";
import {
  cashAccountUsage,
  type PeriodBalanceRow,
  selectOutsidePeriods,
  selectPeriodBalances,
  selectPeriodsForAudit,
} from "./cash-account-queries";
import {
  FOREIGN_KEY_VIOLATION,
  pgErrorCode,
  UNIQUE_VIOLATION,
} from "./db-errors";
import { type AppEnv, actorOf } from "./env";
import {
  idParamSchema,
  respondWithFirstField,
  respondWithFirstIssue,
} from "./validation";

const NOT_FOUND_ERROR = "Kasa - Banka bulunamadı";
const DUPLICATE_NAME_ERROR = "Bu isimde bir Kasa - Banka zaten var";
const PERIOD_NOT_FOUND_ERROR = "Dönem bulunamadı";
const CARRY_ORDER_ERROR = "Kaynak dönem, hedef dönemden önce olmalı";

const cashAccountAuditSpec: AuditSpec = {
  name: { label: "İsim", format: formatAudit.text },
  active: { label: "Durum", format: formatAudit.active },
};

const PERIODS_LABEL = "Dönemler";

const cashAccountColumns = {
  id: cashAccountTable.id,
  name: cashAccountTable.name,
  active: cashAccountTable.active,
  ...cashAccountUsage(),
};

function withNameKey(values: { name: string; active: boolean }) {
  return {
    name: values.name,
    active: values.active,
    nameKey: values.name.toLocaleLowerCase("tr"),
  };
}

/** Create/delete audit details: the fields plus the periods */
function describeAccount(
  account: { name: string; active: boolean },
  periods: readonly {
    startDate: string;
    endDate: string;
    openingBalance: string;
  }[],
) {
  return [
    ...describeFields(cashAccountAuditSpec, account),
    { label: PERIODS_LABEL, value: periodsAuditText(periods) },
  ];
}

/** An account's period rows, grouped by account id */
function groupByAccount(rows: readonly PeriodBalanceRow[]) {
  const groups = new Map<number, PeriodBalanceRow[]>();
  for (const row of rows) {
    const group = groups.get(row.cashAccountId);
    if (group) group.push(row);
    else groups.set(row.cashAccountId, [row]);
  }
  return groups;
}

/**
 * "Bu hesaba ait 2 ödeme ve 1 tahsilat var. …"; null counts when a record
 * was added between the count and the delete
 */
function hasRecordsError(
  counts: {
    paymentCount: number;
    collectionCount: number;
  } | null,
) {
  const parts = counts
    ? [
        counts.paymentCount > 0 && `${counts.paymentCount} ödeme`,
        counts.collectionCount > 0 && `${counts.collectionCount} tahsilat`,
      ].filter(Boolean)
    : ["ödeme veya tahsilat"];
  return `Bu hesaba ait ${parts.join(" ve ")} var. Silmek yerine pasif yapabilirsiniz.`;
}

/** Thrown to roll back a period edit that leaves records outside every period */
class StrandedRecordsError extends Error {
  constructor(
    readonly counts: { collectionCount: number; paymentCount: number },
  ) {
    super("stranded records");
  }
}

/** "Bu değişiklikle 2 tahsilat ve 1 ödeme hiçbir döneme girmeyecek. …" */
function strandedRecordsError({
  collectionCount,
  paymentCount,
}: StrandedRecordsError["counts"]) {
  const parts = [
    collectionCount > 0 && `${collectionCount} tahsilat`,
    paymentCount > 0 && `${paymentCount} ödeme`,
  ].filter(Boolean);
  return `Bu değişiklikle ${parts.join(" ve ")} hiçbir döneme girmeyecek. Önce kayıtların tarihini veya hesabını değiştirin.`;
}

function duplicateName(error: unknown) {
  return pgErrorCode(error) === UNIQUE_VIOLATION;
}

export const cashAccountsRoute = new Hono<AppEnv>()
  .get("/", async (c) => {
    const accounts = await db.select(cashAccountColumns).from(cashAccountTable);
    const periods = groupByAccount(await selectPeriodBalances(db));
    const today = todayInIstanbul();
    const items = accounts.map((account) => {
      const own = periods.get(account.id) ?? [];
      const current = currentPeriodOf(own, today);
      return {
        ...account,
        // the Bakiye of the period today falls in
        balance: current?.balance ?? null,
        currentPeriodStart: current?.startDate ?? null,
        periods: own.map(({ id, startDate, endDate, balance }) => ({
          id,
          startDate,
          endDate,
          balance,
        })),
      };
    });
    return c.json(items.sort((a, b) => compareTr(a.name, b.name)));
  })
  .get(
    "/:id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const [account] = await db
        .select(cashAccountColumns)
        .from(cashAccountTable)
        .where(eq(cashAccountTable.id, c.req.valid("param").id));
      if (!account) return c.json({ error: NOT_FOUND_ERROR }, 404);

      const rows = await selectPeriodBalances(db, [account.id]);
      const outside = await selectOutsidePeriods(db, account.id);
      const today = todayInIstanbul();
      const current = currentPeriodOf(rows, today);
      const balanceOf = new Map(rows.map((row) => [row.id, row.balance]));
      const periods = rows.map(({ cashAccountId: _, ...period }) => ({
        ...period,
        // the devir source's Bakiye now, to tell a stale devir
        sourceBalance:
          period.carriedFromPeriodId === null
            ? null
            : (balanceOf.get(period.carriedFromPeriodId) ?? null),
      }));
      return c.json(
        {
          ...account,
          balance: current?.balance ?? null,
          currentPeriodId: current?.id ?? null,
          // the tab the page opens on, and the Devir box's destination
          openingPeriodId: openingPeriodOf(rows, today)?.id ?? null,
          periods,
          outside,
        },
        200,
      );
    },
  )
  .post(
    "/",
    zValidator("json", cashAccountCreateSchema, respondWithFirstField),
    async (c) => {
      const values = c.req.valid("json");
      try {
        const id = await db.transaction(async (tx) => {
          const [account] = await tx
            .insert(cashAccountTable)
            .values(withNameKey(values))
            .returning();
          const periods = values.periods.map(
            ({ startDate, endDate, openingBalance }) => ({
              startDate,
              endDate,
              openingBalance,
            }),
          );
          await tx.insert(cashAccountPeriodTable).values(
            periods.map((period) => ({
              ...period,
              cashAccountId: account.id,
            })),
          );
          await recordAudit(tx, {
            actor: actorOf(c),
            action: "create",
            entityType: "cash_account",
            entityId: account.id,
            entityLabel: account.name,
            details: describeAccount(account, periods),
          });
          return account.id;
        });
        return c.json({ id, message: "Kasa - Banka kaydedildi" }, 201);
      } catch (error) {
        if (duplicateName(error)) {
          return c.json({ error: DUPLICATE_NAME_ERROR, field: "name" }, 409);
        }
        throw error;
      }
    },
  )
  .patch(
    "/:id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    zValidator("json", cashAccountUpdateSchema, respondWithFirstField),
    async (c) => {
      const { id } = c.req.valid("param");
      const values = c.req.valid("json");
      try {
        const result = await db.transaction(async (tx) => {
          // locked: period edits and devir on one account go one at a time
          const [existing] = await tx
            .select()
            .from(cashAccountTable)
            .where(eq(cashAccountTable.id, id))
            .for("update");
          if (!existing) return "not found";

          const changes = diffFields(cashAccountAuditSpec, existing, values);
          if (values.periods) {
            // checks every id before writing anything
            const periods = await replacePeriods(tx, id, values.periods);
            if (periods === "unknown period") return "unknown period";
            if ("stranded" in periods) {
              throw new StrandedRecordsError(periods.stranded);
            }
            changes.push(
              ...change(PERIODS_LABEL, periods.before, periods.after),
            );
          }

          await tx
            .update(cashAccountTable)
            .set(withNameKey(values))
            .where(eq(cashAccountTable.id, id));
          if (changes.length > 0) {
            await recordAudit(tx, {
              actor: actorOf(c),
              action: "update",
              entityType: "cash_account",
              entityId: id,
              entityLabel: values.name,
              changes,
            });
          }
          return "saved";
        });
        if (result === "not found") {
          return c.json({ error: NOT_FOUND_ERROR }, 404);
        }
        if (result === "unknown period") {
          return c.json(
            { error: PERIOD_NOT_FOUND_ERROR, field: "periods" },
            409,
          );
        }
        return c.json({ id, message: "Kasa - Banka güncellendi" }, 200);
      } catch (error) {
        if (error instanceof StrandedRecordsError) {
          return c.json(
            { error: strandedRecordsError(error.counts), field: "periods" },
            409,
          );
        }
        if (duplicateName(error)) {
          return c.json({ error: DUPLICATE_NAME_ERROR, field: "name" }, 409);
        }
        throw error;
      }
    },
  )
  .post(
    "/:id/carry-over",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    zValidator("json", carryOverSchema, respondWithFirstField),
    async (c) => {
      const { id } = c.req.valid("param");
      const { fromPeriodId, toPeriodId } = c.req.valid("json");

      const result = await db.transaction(async (tx) => {
        // locked: period edits and devir on one account go one at a time
        const [account] = await tx
          .select({ name: cashAccountTable.name })
          .from(cashAccountTable)
          .where(eq(cashAccountTable.id, id))
          .for("update");
        if (!account) return { status: 404, error: NOT_FOUND_ERROR } as const;

        const periods = await periodsOfAccount(tx, id, [
          fromPeriodId,
          toPeriodId,
        ]);
        const from = periods.find((period) => period.id === fromPeriodId);
        const to = periods.find((period) => period.id === toPeriodId);
        if (!from || !to) {
          return { status: 404, error: PERIOD_NOT_FOUND_ERROR } as const;
        }
        if (from.startDate >= to.startDate) {
          return { status: 400, error: CARRY_ORDER_ERROR } as const;
        }

        const balances = await selectPeriodBalances(tx, [id]);
        const amount = balances.find((row) => row.id === from.id)
          ?.balance as string;
        await tx
          .update(cashAccountPeriodTable)
          .set({
            openingBalance: amount,
            carriedFromPeriodId: from.id,
            carriedAmount: amount,
          })
          .where(eq(cashAccountPeriodTable.id, to.id));

        // written even when the amount didn't change: the devir happened
        await recordAudit(tx, {
          actor: actorOf(c),
          action: "carry_over",
          entityType: "cash_account",
          entityId: id,
          entityLabel: account.name,
          details: [
            { label: "Kaynak Dönem", value: isoToDisplay(from.startDate) },
            { label: "Hedef Dönem", value: isoToDisplay(to.startDate) },
            {
              label: "Önceki Başlangıç Bakiyesi",
              value: formatAmountText(to.openingBalance),
            },
            {
              label: "Yeni Başlangıç Bakiyesi",
              value: formatAmountText(amount),
            },
          ],
        });
        return { status: 200, amount } as const;
      });

      if (result.status !== 200) {
        return c.json({ error: result.error }, result.status);
      }
      return c.json(
        { message: "Devir yapıldı", openingBalance: result.amount },
        200,
      );
    },
  )
  .delete(
    "/:id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");

      const result = await db
        .transaction(async (tx) => {
          // one at a time: inside a transaction they share one connection
          const paymentCount = await tx.$count(
            paymentTable,
            eq(paymentTable.cashAccountId, id),
          );
          const collectionCount = await tx.$count(
            collectionTable,
            eq(collectionTable.cashAccountId, id),
          );
          if (paymentCount > 0 || collectionCount > 0) {
            return { refused: { paymentCount, collectionCount } };
          }

          const periods = await selectPeriodsForAudit(tx, [id]);
          const [account] = await tx
            .delete(cashAccountTable)
            .where(eq(cashAccountTable.id, id))
            .returning();
          if (!account) return null;

          await recordAudit(tx, {
            actor: actorOf(c),
            action: "delete",
            entityType: "cash_account",
            entityId: id,
            entityLabel: account.name,
            details: describeAccount(account, periods),
          });
          return { refused: undefined };
        })
        .catch((error) => {
          // a record added between the count and the delete
          if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) {
            return { refused: null };
          }
          throw error;
        });

      if (!result) return c.json({ error: NOT_FOUND_ERROR }, 404);
      if (result.refused !== undefined) {
        return c.json({ error: hasRecordsError(result.refused) }, 409);
      }
      return c.json({ message: "Kasa - Banka silindi" }, 200);
    },
  );
