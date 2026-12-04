import { PDFDocument, PDFHexString, PDFName, PDFNumber } from "pdf-lib";
import { defaultBorderWidth, Mark } from "./notes";
import { quadPoints, textMarkBounds } from "./markup";

const number = (value: number) => PDFNumber.of(value).toString();

const subtypes: Record<Mark["kind"], string> = {
  rectangle: "Square", highlight: "Highlight", underline: "Underline", strikeout: "StrikeOut",
};

export async function annotatedPdf(bytes: ArrayBuffer, marks: Mark[]): Promise<{ bytes?: Uint8Array<ArrayBuffer>; skipped: number }> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  const { context } = pdf;
  let skipped = 0;
  let exported = 0;
  for (const mark of marks) {
    const square = mark.kind === "rectangle";
    const highlight = mark.kind === "highlight";
    const dashed = mark.border === "dashed";
    const color = [1, 3, 5].map((offset) => parseInt(mark.color.slice(offset, offset + 2), 16) / 255);
    for (const area of mark.areas) {
      const page = pages[area.page - 1];
      if (!page) {
        skipped++;
        continue;
      }
      const crop = page.getCropBox();
      const rects = area.rects.filter(([left, bottom, right, top]) =>
        left < crop.x + crop.width && right > crop.x && bottom < crop.y + crop.height && top > crop.y);
      skipped += area.rects.length - rects.length;
      if (!rects.length) continue;

      let [left, bottom, right, top] = rects[0];
      for (const [x1, y1, x2, y2] of rects) {
        left = Math.min(left, x1);
        bottom = Math.min(bottom, y1);
        right = Math.max(right, x2);
        top = Math.max(top, y2);
      }
      const width = right - left;
      const height = top - bottom;
      const stroke = Math.min(mark.borderWidth ?? defaultBorderWidth, width / 3, height / 3);
      const rgb = color.map(number).join(" ");
      const rotation = page.getRotation().angle;
      const boxes = rects.map((rect) => {
        const [x1, y1, x2, y2] = mark.kind === "rectangle" ? rect : textMarkBounds(rect, mark.kind, rotation, mark.borderWidth);
        return [x1 - left, y1 - bottom, x2 - x1, y2 - y1].map(number).join(" ") + " re";
      }).join("\n");
      const commands = square
        ? [
          rgb + " RG", number(stroke) + " w", dashed ? "[5 3] 0 d" : "[] 0 d",
          [stroke / 2, stroke / 2, width - stroke, height - stroke].map(number).join(" ") + " re S",
        ]
        : [...(highlight ? ["/Mark gs"] : []), rgb + " rg", boxes, "f"];
      const appearance = context.flateStream(["q", ...commands, "Q"].join("\n"), {
        Type: "XObject", Subtype: "Form", BBox: [0, 0, width, height],
        Resources: highlight ? { ExtGState: { Mark: { Type: "ExtGState", ca: 0.35, BM: "Multiply" } } } : {},
      });

      const annotation = context.obj({
        Type: "Annot", Subtype: subtypes[mark.kind],
        Rect: [left, bottom, right, top], C: color, F: 4,
        AP: { N: context.register(appearance) },
      });
      if (square) {
        annotation.set(PDFName.of("BS"), context.obj({ W: stroke, S: dashed ? "D" : "S", ...(dashed ? { D: [5, 3] } : {}) }));
      } else {
        const quads = rects.flatMap((rect) => quadPoints(rect, rotation));
        annotation.set(PDFName.of("QuadPoints"), context.obj(quads));
        if (highlight) annotation.set(PDFName.of("CA"), context.obj(0.35));
      }
      if (mark.note) annotation.set(PDFName.of("Contents"), PDFHexString.fromText(mark.note));
      page.node.addAnnot(context.register(annotation));
      exported++;
    }
  }
  return { bytes: exported ? new Uint8Array(await pdf.save()) : undefined, skipped };
}

export function downloadPdf(doc: Document, name: string, bytes: Uint8Array<ArrayBuffer>): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = doc.body.createEl("a", { href: url });
  link.download = name;
  link.click();
  link.remove();
  doc.win.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
