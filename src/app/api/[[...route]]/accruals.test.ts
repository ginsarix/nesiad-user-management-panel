import { and, eq, gt, inArray, max } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import {
  accrualTable,
  auditLogTable,
  collectionTable,
  memberTable,
  parameterTable,
} from "@/db/schema";
import type { MemberStatus } from "@/lib/member-status";
import { AIDAT_NAME_KEY, type ParameterKind } from "@/lib/parameters";
import {
  deleteTestCashAccounts,
  insertTestCashAccount,
} from "@/test/cash-accounts";
import { accrualsRoute } from "./accruals";
import { membersRoute } from "./members";
import { parametersRoute } from "./parameters";

// There is one Tahakkuk list and tests run on the development database:
// keep its rows and put them back afterwards. Every test touching the
// accrual table lives in this file, so they never run in parallel.
let savedRows: (typeof accrualTable.$inferSelect)[] = [];
let lastAuditId = 0;
const memberIds: number[] = [];
const parameterIds: number[] = [];
const collectionIds: number[] = [];
const cashAccountIds: number[] = [];
const suffix = crypto.randomUUID().slice(0, 8);

beforeAll(async () => {
  savedRows = await db.select().from(accrualTable);
  const [row] = await db
    .select({ id: max(auditLogTable.id) })
    .from(auditLogTable);
  lastAuditId = row?.id ?? 0;
});

afterAll(async () => {
  await db.transaction(async (tx) => {
    await tx.delete(accrualTable);
    if (savedRows.length) {
      await tx.insert(accrualTable).overridingSystemValue().values(savedRows);
    }
  });
  await db
    .delete(auditLogTable)
    .where(
      and(
        eq(auditLogTable.entityType, "accrual"),
        gt(auditLogTable.id, lastAuditId),
      ),
    );
  if (collectionIds.length) {
    await db
      .delete(collectionTable)
      .where(inArray(collectionTable.id, collectionIds));
  }
  await deleteTestCashAccounts(cashAccountIds);
  // after the list is restored: their rows are gone by then
  if (memberIds.length) {
    await db.delete(memberTable).where(inArray(memberTable.id, memberIds));
  }
  if (parameterIds.length) {
    await db
      .delete(parameterTable)
      .where(inArray(parameterTable.id, parameterIds));
  }
});

/** A __test__ member named "__test__ <name> <suffix>" */
async function addMember(name: string, status: MemberStatus = "active") {
  const [member] = await db
    .insert(memberTable)
    .values({ firstName: `__test__ ${name}`, lastName: suffix, status })
    .returning({ id: memberTable.id });
  memberIds.push(member.id);
  return { id: member.id, name: `__test__ ${name} ${suffix}` };
}

/** A __test__ Tahsilat Türü (or another list's entry), inserted directly */
async function addParameter(
  name: string,
  kind: ParameterKind = "collection_category",
) {
  const fullName = `__test__ ${name} ${suffix}`;
  const [parameter] = await db
    .insert(parameterTable)
    .values({ kind, name: fullName, nameKey: fullName.toLocaleLowerCase("tr") })
    .returning({ id: parameterTable.id, name: parameterTable.name });
  parameterIds.push(parameter.id);
  return parameter;
}

type Row = { memberId: number; categoryId: number; amount: string };

async function getAccruals() {
  return (await (await accrualsRoute.request("/")).json()) as {
    rows: (Row & {
      memberName: string;
      memberActive: boolean;
      categoryName: string;
    })[];
    version: string;
  };
}

function putAccruals(rows: Row[], version: string) {
  return accrualsRoute.request("/", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows, version }),
  });
}

async function lastEntry() {
  const entries = await db
    .select()
    .from(auditLogTable)
    .where(
      and(
        eq(auditLogTable.entityType, "accrual"),
        gt(auditLogTable.id, lastAuditId),
      ),
    )
    .orderBy(auditLogTable.id);
  return entries.at(-1);
}

describe("Tahakkuk", () => {
  it("replaces the list, returns it in order with a new version and records it", async () => {
    const ali = await addMember("Ali");
    const ayse = await addMember("Ayşe");
    const aidat = await addParameter("2027 Aidatı");
    const cleared = await putAccruals([], (await getAccruals()).version);
    expect(cleared.status).toBe(200);
    const empty = (await cleared.json()) as { version: string };

    const rows = [
      { memberId: ali.id, categoryId: aidat.id, amount: "1000.00" },
      { memberId: ayse.id, categoryId: aidat.id, amount: "50.25" },
    ];
    const res = await putAccruals(rows, empty.version);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { version: string; message: string };
    expect(body.message).toBe("Tahakkuk kaydedildi");
    expect(body.version).not.toBe(empty.version);

    const saved = await getAccruals();
    expect(saved.version).toBe(body.version);
    expect(saved.rows).toMatchObject([
      {
        ...rows[0],
        memberName: ali.name,
        memberActive: true,
        categoryName: aidat.name,
      },
      { ...rows[1], memberName: ayse.name },
    ]);
    const entry = await lastEntry();
    expect(entry).toMatchObject({ action: "update", entityLabel: "Tahakkuk" });
    expect(entry?.changes).toEqual([
      {
        label: "Tahakkuk",
        from: "—",
        to: `${ali.name}: ${aidat.name} 1.000,00 TL, ${ayse.name}: ${aidat.name} 50,25 TL`,
      },
    ]);

    // the same rows again: nothing to record, same version
    const again = await putAccruals(rows, body.version);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { version: string }).version).toBe(
      body.version,
    );
    expect((await lastEntry())?.id).toBe(entry?.id);
  });

  it("changes the version when only the Aidat changes", async () => {
    const ali = await addMember("Aidatı Değişen");
    const first = await addParameter("Birinci");
    const second = await addParameter("İkinci");
    const saved = await putAccruals(
      [{ memberId: ali.id, categoryId: first.id, amount: "1.00" }],
      (await getAccruals()).version,
    );
    const { version } = (await saved.json()) as { version: string };
    const changed = await putAccruals(
      [{ memberId: ali.id, categoryId: second.id, amount: "1.00" }],
      version,
    );
    expect(((await changed.json()) as { version: string }).version).not.toBe(
      version,
    );
  });

  it("refuses a save started from an older version", async () => {
    const ali = await addMember("Eski");
    const aidat = await addParameter("Eski Aidat");
    const { version } = await getAccruals();
    const first = await putAccruals(
      [{ memberId: ali.id, categoryId: aidat.id, amount: "1.00" }],
      version,
    );
    expect(first.status).toBe(200);

    const second = await putAccruals(
      [{ memberId: ali.id, categoryId: aidat.id, amount: "9.00" }],
      version,
    );
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toBe(
      "Tahakkuk siz düzenlerken başka biri tarafından değiştirildi. Değişikliklerinizi not alıp sayfayı yenileyin.",
    );
    expect((await getAccruals()).rows).toMatchObject([
      { memberId: ali.id, amount: "1.00" },
    ]);
  });

  it("a new tahakkuk row refuses an Aday, Reddedildi or Pasif member", async () => {
    const aidat = await addParameter("Pasif Aidat");
    const { version } = await getAccruals();
    for (const status of ["candidate", "rejected", "passive"] as const) {
      const member = await addMember(`Aktif Değil ${status}`, status);
      const refused = await putAccruals(
        [{ memberId: member.id, categoryId: aidat.id, amount: "1.00" }],
        version,
      );
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({
        error: "Aktif olmayan üye eklenemez",
        field: "rows.0.memberId",
      });
    }

    const unknown = await putAccruals(
      [{ memberId: 2147483000, categoryId: aidat.id, amount: "1.00" }],
      version,
    );
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({
      error: "Seçilen üye bulunamadı",
      field: "rows.0.memberId",
    });
  });

  it("needs the Aidat to be a Tahsilat Türü", async () => {
    const ali = await addMember("Yanlış Liste");
    const aidat = await addParameter("Doğru Aidat");
    const method = await addParameter("Nakit", "payment_category");
    const res = await putAccruals(
      [
        { memberId: ali.id, categoryId: aidat.id, amount: "1.00" },
        { memberId: ali.id, categoryId: method.id, amount: "1.00" },
      ],
      (await getAccruals()).version,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Seçilen aidat bulunamadı",
      field: "rows.1.categoryId",
    });

    const missing = await accrualsRoute.request("/", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rows: [{ memberId: ali.id, amount: "1.00" }],
        version: (await getAccruals()).version,
      }),
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({
      error: "Tahakkuk Türü seçin",
      field: "rows.0.categoryId",
    });
  });

  it("editing the tahakkuk keeps a member that became Pasif after being saved", async () => {
    const ali = await addMember("Sonra Pasif");
    const aidat = await addParameter("Sonra Aidat");
    const rows = [{ memberId: ali.id, categoryId: aidat.id, amount: "5.00" }];
    const saved = await putAccruals(rows, (await getAccruals()).version);
    const { version } = (await saved.json()) as { version: string };
    await db
      .update(memberTable)
      .set({ status: "passive" })
      .where(eq(memberTable.id, ali.id));

    const res = await putAccruals(
      [...rows, { memberId: ali.id, categoryId: aidat.id, amount: "6.00" }],
      version,
    );
    expect(res.status).toBe(200);
    expect((await getAccruals()).rows).toMatchObject([
      { memberId: ali.id, memberActive: false, amount: "5.00" },
      { memberId: ali.id, amount: "6.00" },
    ]);
  });
});

describe("records a tahakkuk row holds on to", () => {
  it("counts it on the member and refuses to delete them", async () => {
    const [member] = await db
      .insert(memberTable)
      .values({ firstName: "__test__ Silinemez", lastName: suffix })
      .returning({ id: memberTable.id });
    memberIds.push(member.id);
    const aidat = await addParameter("Silinemez Aidat");
    // straight into the table: the row only needs to exist
    await db.insert(accrualTable).values({
      memberId: member.id,
      categoryId: aidat.id,
      amount: "1.00",
      position: 1_000_000,
    });

    const detail = await (await membersRoute.request(`/${member.id}`)).json();
    expect(detail.recordCounts.accruals).toBe(1);
    // the details page lists the rows with their Tahakkuk Türü
    expect(detail.accruals).toEqual([
      { id: expect.any(Number), categoryName: aidat.name, amount: "1.00" },
    ]);

    const del = await membersRoute.request(`/${member.id}`, {
      method: "DELETE",
    });
    expect(del.status).toBe(409);
    expect(((await del.json()) as { error: string }).error).toBe(
      "Bu üyeye ait 1 tahakkuk var. Silmek yerine pasif yapabilirsiniz.",
    );

    // afterAll puts the saved list back before the member goes
    await db.delete(accrualTable).where(eq(accrualTable.memberId, member.id));
  });

  it("counts it on the Tahsilat Türü and refuses to delete it", async () => {
    const ali = await addMember("Türü Silinemez");
    const aidat = await addParameter("Kullanılan Aidat");
    const res = await putAccruals(
      [{ memberId: ali.id, categoryId: aidat.id, amount: "1.00" }],
      (await getAccruals()).version,
    );
    expect(res.status).toBe(200);

    const listed = (
      (await (await parametersRoute.request("/")).json()) as {
        id: number;
        usageCount: number;
      }[]
    ).find((p) => p.id === aidat.id);
    expect(listed?.usageCount).toBe(1);

    const del = await parametersRoute.request(`/${aidat.id}`, {
      method: "DELETE",
    });
    expect(del.status).toBe(409);
    expect(((await del.json()) as { error: string }).error).toBe(
      "Bu kayıt 1 tahsilat veya tahakkuk kaydında kullanılıyor, silinemez.",
    );

    // empty the list so afterAll can delete the test records
    await putAccruals([], (await getAccruals()).version);
  });
});

describe("the members list's Aidat", () => {
  /** The real "Aidat" Tahsilat Türü, made (and removed afterwards) if missing */
  async function aidatCategory() {
    const [existing] = await db
      .select({ id: parameterTable.id })
      .from(parameterTable)
      .where(
        and(
          eq(parameterTable.kind, "collection_category"),
          eq(parameterTable.nameKey, AIDAT_NAME_KEY),
        ),
      );
    if (existing) return existing.id;
    const [created] = await db
      .insert(parameterTable)
      .values({ kind: "collection_category", name: "Aidat", nameKey: "aidat" })
      .returning({ id: parameterTable.id });
    parameterIds.push(created.id);
    return created.id;
  }

  it("is the Aidat tahakkuk minus the Aidat tahsilatlar, null without either", async () => {
    const aidat = await aidatCategory();
    const other = await addParameter("Aidat Değil");
    const cashAccountId = await insertTestCashAccount(
      `__test__ Aidat Kasa ${suffix}`,
      cashAccountIds,
    );
    const owes = await addMember("Borçlu");
    const paid = await addMember("Ödedi");
    const over = await addMember("Fazla Ödedi");
    const otherOnly = await addMember("Başka Tür");
    const nothing = await addMember("Hiçbiri");

    const res = await putAccruals(
      [
        { memberId: owes.id, categoryId: aidat, amount: "1000.00" },
        { memberId: paid.id, categoryId: aidat, amount: "600.00" },
        { memberId: paid.id, categoryId: aidat, amount: "400.50" },
        { memberId: over.id, categoryId: aidat, amount: "500.00" },
        // another Tahakkuk Türü doesn't count
        { memberId: owes.id, categoryId: other.id, amount: "99.00" },
        { memberId: otherOnly.id, categoryId: other.id, amount: "300.00" },
      ],
      (await getAccruals()).version,
    );
    expect(res.status).toBe(200);

    const collections = await db
      .insert(collectionTable)
      .values(
        [
          { memberId: owes.id, categoryId: aidat, amount: "400.00" },
          { memberId: owes.id, categoryId: other.id, amount: "50.00" },
          { memberId: paid.id, categoryId: aidat, amount: "1000.50" },
          { memberId: over.id, categoryId: aidat, amount: "700.00" },
          { memberId: otherOnly.id, categoryId: other.id, amount: "300.00" },
        ].map((row) => ({ ...row, cashAccountId, date: "2026-01-15" })),
      )
      .returning({ id: collectionTable.id });
    collectionIds.push(...collections.map((row) => row.id));

    const members = (await (await membersRoute.request("/")).json()) as {
      id: number;
      aidatBalance: string | null;
    }[];
    const balanceOf = (id: number) =>
      members.find((member) => member.id === id)?.aidatBalance;
    expect(balanceOf(owes.id)).toBe("600.00");
    expect(balanceOf(paid.id)).toBe("0.00");
    expect(balanceOf(over.id)).toBe("-200.00");
    expect(balanceOf(otherOnly.id)).toBeNull();
    expect(balanceOf(nothing.id)).toBeNull();

    // empty the list so afterAll can delete the test records
    await putAccruals([], (await getAccruals()).version);
  });
});
