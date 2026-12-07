import type { Context } from "hono";
import type { CellObject } from "write-excel-file/node";
import { todayInIstanbul } from "@/lib/dates";
import { foldTr } from "@/lib/turkish";

const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** TL with two decimals; Excel applies the viewer's separators */
export const AMOUNT_FORMAT = '#,##0.00 "₺"';
export const DATE_FORMAT = "dd.mm.yyyy";

export function header(text: string): CellObject {
  return { value: text, fontWeight: "bold" };
}

/** A "1250.50" amount as a number cell */
export function amountCell(amount: string): CellObject {
  return { value: Number(amount), type: Number, format: AMOUNT_FORMAT };
}

/** A yyyy-aa-gg date as a date cell (midnight UTC, so no day shift) */
export function dateCell(isoDate: string): CellObject {
  return {
    value: new Date(`${isoDate}T00:00:00Z`),
    type: Date,
    format: DATE_FORMAT,
  };
}

/** The file as a download named e.g. "odemeler-2026-11-10.xlsx" */
export function xlsxResponse(
  c: Context,
  buffer: Buffer,
  baseName: "odemeler" | "cariler" | "tahsilatlar" | "uyeler",
) {
  return xlsxFileResponse(c, buffer, `${baseName}-${todayInIstanbul()}.xlsx`);
}

/** One member's file, named after them: "Ayşe Işık 2026-11-10.xlsx" */
export function memberXlsxResponse(c: Context, buffer: Buffer, name: string) {
  // characters Windows or macOS refuse in a file name
  const safe = name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return xlsxFileResponse(
    c,
    buffer,
    `${safe || "uye"} ${todayInIstanbul()}.xlsx`,
  );
}

/**
 * Turkish letters go in `filename*` (UTF-8), with an ASCII `filename`
 * ("ayse-isik-2026-11-10.xlsx") for clients that don't read it
 */
function xlsxFileResponse(c: Context, buffer: Buffer, fileName: string) {
  const ascii = /^[\x20-\x7e]+$/.test(fileName);
  const fallback = ascii
    ? fileName
    : foldTr(fileName)
        .replace(/[^a-z0-9.-]+/g, "-")
        .replace(/^-+/, "");
  return c.body(new Uint8Array(buffer), 200, {
    "Content-Type": XLSX_TYPE,
    "Content-Disposition": ascii
      ? `attachment; filename="${fileName}"`
      : `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "no-store",
  });
}
