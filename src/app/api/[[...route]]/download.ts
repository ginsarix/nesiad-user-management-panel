import type { Context } from "hono";
import { todayInIstanbul } from "@/lib/dates";
import { foldTr } from "@/lib/turkish";

const CONTENT_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  zip: "application/zip",
} as const;

export type DownloadExtension = keyof typeof CONTENT_TYPES;

/** "Ayşe Işık 2026-11-10.pdf": a member's file, named after them */
export function memberFileName(name: string, extension: DownloadExtension) {
  // characters Windows or macOS refuse in a file name
  const safe = name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${safe || "uye"} ${todayInIstanbul()}.${extension}`;
}

/** "uyeler-2026-11-10.zip" */
export function datedFileName(baseName: string, extension: DownloadExtension) {
  return `${baseName}-${todayInIstanbul()}.${extension}`;
}

/**
 * The bytes as a download. A name with Turkish letters goes in `filename*`
 * (UTF-8), with an ASCII `filename` ("ayse-isik-2026-11-10.pdf") for
 * clients that don't read it.
 */
export function downloadResponse(
  c: Context,
  bytes: Uint8Array,
  fileName: string,
) {
  const extension = fileName.slice(
    fileName.lastIndexOf(".") + 1,
  ) as DownloadExtension;
  const ascii = /^[\x20-\x7e]+$/.test(fileName);
  const fallback = ascii
    ? fileName
    : foldTr(fileName)
        .replace(/[^a-z0-9.-]+/g, "-")
        .replace(/^-+/, "");
  return c.body(new Uint8Array(bytes), 200, {
    "Content-Type": CONTENT_TYPES[extension],
    "Content-Disposition": ascii
      ? `attachment; filename="${fileName}"`
      : `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "no-store",
  });
}
