import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { parameterTable } from "@/db/schema";
import { AIDAT_NAME_KEY } from "@/lib/parameters";

/**
 * The real "Aidat" Tahsilat Türü, made if missing. It is never deleted:
 * test files run in parallel and several use it, so one file's cleanup
 * would pull it from under another's records.
 */
export async function aidatCategoryId() {
  await db
    .insert(parameterTable)
    .values({
      kind: "collection_category",
      name: "Aidat",
      nameKey: AIDAT_NAME_KEY,
    })
    .onConflictDoNothing();
  const [row] = await db
    .select({ id: parameterTable.id })
    .from(parameterTable)
    .where(
      and(
        eq(parameterTable.kind, "collection_category"),
        eq(parameterTable.nameKey, AIDAT_NAME_KEY),
      ),
    );
  return row.id;
}
