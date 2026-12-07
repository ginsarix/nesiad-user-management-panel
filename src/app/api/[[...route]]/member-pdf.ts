import { readFile } from "node:fs/promises";
import path from "node:path";
import PDFDocument from "pdfkit";
import { isoToDisplay, todayInIstanbul } from "@/lib/dates";

/** One member's sheet: the export's fields, grouped like the details page */
export type MemberPdfContent = {
  name: string;
  /** "Firma · Görev" under the name */
  subtitle: string | null;
  /** a JPEG or PNG; null when the member has none */
  photo: Buffer | null;
  sections: { title: string; fields: { label: string; value: string }[] }[];
};

const NAVY = "#173556";
const GOLD = "#be9c3a";
const MUTED = "#5f6b78";
const BORDER = "#e3e6ea";
const TEXT = "#1c2733";

const MARGIN = 50;
const LABEL_WIDTH = 140;
const VALUE_SIZE = 9.5;
const PHOTO = { width: 84, height: 104 };
/** room kept at the bottom of every page for the footer */
const FOOTER_SPACE = 52;

// Roboto, the panel's font: the PDF's built-in fonts have no ş, ğ, ı or İ.
// Read once; next.config.ts traces assets/fonts into the deployed build.
let fonts: Promise<{ regular: Buffer; bold: Buffer }> | undefined;
function loadFonts() {
  const dir = path.join(
    /*turbopackIgnore: true*/ process.cwd(),
    "assets/fonts",
  );
  fonts ??= Promise.all([
    readFile(path.join(dir, "Roboto-Regular.ttf")),
    readFile(path.join(dir, "Roboto-Bold.ttf")),
  ]).then(([regular, bold]) => ({ regular, bold }));
  return fonts;
}

/** A member's details as an A4 PDF, page numbers in the footer */
export async function memberPdf(content: MemberPdfContent): Promise<Buffer> {
  const { regular, bold } = await loadFonts();
  // font: null skips loading Helvetica, which isn't used
  const doc = new PDFDocument({
    size: "A4",
    font: null as unknown as string,
    bufferPages: true,
    margins: { top: MARGIN, bottom: 20, left: MARGIN, right: MARGIN },
    info: { Title: content.name, Author: "NESIAD" },
  });
  doc.registerFont("regular", regular);
  doc.registerFont("bold", bold);

  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const left = MARGIN;
  const width = doc.page.width - 2 * MARGIN;
  const bottom = () => doc.page.height - FOOTER_SPACE;

  // header: name and company on the left, photo on the right
  doc
    .font("bold")
    .fontSize(9)
    .fillColor(GOLD)
    .text("NESIAD · ÜYE BİLGİLERİ", left, MARGIN, { characterSpacing: 0.5 });
  const textWidth = width - (content.photo ? PHOTO.width + 16 : 0);
  doc
    .font("bold")
    .fontSize(20)
    .fillColor(NAVY)
    .text(content.name, left, doc.y + 6, { width: textWidth });
  if (content.subtitle) {
    doc
      .font("regular")
      .fontSize(11)
      .fillColor(MUTED)
      .text(content.subtitle, left, doc.y + 2, { width: textWidth });
  }
  let y = doc.y;
  if (content.photo) {
    const x = left + width - PHOTO.width;
    try {
      doc.image(content.photo, x, MARGIN, {
        fit: [PHOTO.width, PHOTO.height],
        align: "center",
        valign: "center",
      });
      doc
        .lineWidth(0.5)
        .strokeColor(BORDER)
        .rect(x, MARGIN, PHOTO.width, PHOTO.height)
        .stroke();
      y = Math.max(y, MARGIN + PHOTO.height);
    } catch (error) {
      // a damaged photo file shouldn't stop the export
      console.error("Member PDF photo skipped", error);
    }
  }
  y += 14;

  for (const section of content.sections) {
    // keep a section title with at least its first row
    if (y + 50 > bottom()) {
      doc.addPage();
      y = MARGIN;
    }
    doc
      .font("bold")
      .fontSize(11)
      .fillColor(NAVY)
      .text(section.title, left, y, { width });
    y = doc.y + 4;
    doc
      .moveTo(left, y)
      .lineTo(left + width, y)
      .lineWidth(1)
      .strokeColor(NAVY)
      .stroke();
    y += 5;

    for (const field of section.fields) {
      const valueOptions = { width: width - LABEL_WIDTH };
      doc.font("regular").fontSize(VALUE_SIZE);
      const height = Math.max(
        doc.heightOfString(field.value, valueOptions),
        doc
          .font("regular")
          .fontSize(9)
          .heightOfString(field.label, {
            width: LABEL_WIDTH - 10,
          }),
      );
      if (y + height + 8 > bottom()) {
        doc.addPage();
        y = MARGIN;
      }
      doc
        .font("regular")
        .fontSize(9)
        .fillColor(MUTED)
        .text(field.label, left, y + 1, { width: LABEL_WIDTH - 10 });
      doc
        .font("regular")
        .fontSize(VALUE_SIZE)
        .fillColor(TEXT)
        .text(field.value, left + LABEL_WIDTH, y, valueOptions);
      y += height + 2.5;
      doc
        .moveTo(left, y)
        .lineTo(left + width, y)
        .lineWidth(0.5)
        .strokeColor(BORDER)
        .stroke();
      y += 2.5;
    }
    y += 10;
  }

  // footer on every page
  const created = `Oluşturulma: ${isoToDisplay(todayInIstanbul())}`;
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const footerY = doc.page.height - 40;
    doc.font("regular").fontSize(8).fillColor(MUTED);
    doc.text(`${content.name} · ${created}`, left, footerY, {
      width: width - 80,
      lineBreak: false,
      ellipsis: true,
    });
    doc.text(`Sayfa ${i + 1} / ${range.count}`, left, footerY, {
      width,
      align: "right",
      lineBreak: false,
    });
  }

  doc.end();
  return done;
}
