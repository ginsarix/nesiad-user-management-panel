import { describe, expect, it } from "vitest";
import { fileNameOf } from "./download-file";

describe("fileNameOf", () => {
  it("prefers the UTF-8 name", () => {
    expect(
      fileNameOf(
        `attachment; filename="ayse-isik-2026-12-07.pdf"; filename*=UTF-8''${encodeURIComponent("Ayşe Işık 2026-12-07.pdf")}`,
      ),
    ).toBe("Ayşe Işık 2026-12-07.pdf");
  });

  it("reads a plain name", () => {
    expect(fileNameOf('attachment; filename="uyeler-2026-12-07.zip"')).toBe(
      "uyeler-2026-12-07.zip",
    );
  });

  it("falls back to the plain name when the UTF-8 one is broken", () => {
    expect(
      fileNameOf(`attachment; filename="a.pdf"; filename*=UTF-8''%E0%A4%A`),
    ).toBe("a.pdf");
  });

  it("gives null without a header", () => {
    expect(fileNameOf(null)).toBeNull();
  });
});
