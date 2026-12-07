import { throwResponseError } from "./fetches/errors";

/**
 * Fetches a file the API sends as an attachment and saves it under the name
 * the API gave it. Unlike a plain link or form, the caller knows when it's
 * done, so it can show progress. Throws the API's `{ error }` message.
 */
export async function downloadFile(
  url: string,
  fields?: Record<string, string>,
) {
  const res = await fetch(
    url,
    fields ? { method: "POST", body: new URLSearchParams(fields) } : undefined,
  );
  if (!res.ok) await throwResponseError(res, "Dosya indirilemedi");

  const name = fileNameOf(res.headers.get("Content-Disposition"));
  const href = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = href;
  if (name) link.download = name;
  link.click();
  // the browser has taken the file by the next task
  setTimeout(() => URL.revokeObjectURL(href), 0);
}

/** `filename*=UTF-8''…` (Turkish letters) if there is one, else `filename="…"` */
export function fileNameOf(disposition: string | null) {
  if (!disposition) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1]);
    } catch {
      // fall back to the plain name
    }
  }
  return /filename="([^"]*)"/i.exec(disposition)?.[1] ?? null;
}
