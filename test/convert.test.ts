import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

let att: typeof import("../server/attachments.js");

beforeAll(async () => {
  process.env.SWITCHBOARD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "sb-conv-"));
  att = await import("../server/attachments.js");
});

/** A minimal one-page PDF with real text (pdf.js rebuilds the xref table). */
function textPdf(lines: string[]) {
  const stream = "BT /F1 12 Tf 72 720 Td 14 TL " + lines.map((l) => `(${l}) Tj T*`).join(" ") + " ET";
  return Buffer.from(
    `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length ${stream.length} >> stream
${stream}
endstream endobj
trailer << /Root 1 0 R >>
%%EOF`,
    "latin1",
  );
}

/** A page with no text at all, like a scan. */
const blankPdf = () => textPdf([]);

/** A minimal .docx: a zip with one document part. */
function docx(dir: string) {
  const py = `
import zipfile, sys
z = zipfile.ZipFile(sys.argv[1], 'w')
z.writestr('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
z.writestr('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
z.writestr('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Payment spec</w:t></w:r></w:p><w:p><w:r><w:t>Retries back off after 2 seconds.</w:t></w:r></w:p></w:body></w:document>')
z.close()`;
  const out = path.join(dir, "spec.docx");
  execFileSync("python", ["-c", py, out]);
  return fs.readFileSync(out);
}

describe("attachments", () => {
  it("saves under the data folder and converts a PDF to Markdown", async () => {
    const a = att.saveAttachment("c:\\proj", "Spec v2.pdf", textPdf(["Webhook retry spec", "Retries back off after 2 seconds."]));
    expect(a.kind).toBe("pdf");
    expect(a.path.startsWith(process.env.SWITCHBOARD_HOME!)).toBe(true);
    const c = await att.convert(a.path);
    const md = fs.readFileSync(c.path, "utf8");
    expect(md).toContain("Webhook retry spec");
    expect(md).toContain("Retries back off after 2 seconds.");
    expect(c.pages).toBe(1);
    expect(c.tokens).toBe(Math.ceil(c.chars / 4));
    expect(c.warning).toMatch(/Images/);
  });

  it("refuses a PDF with no text layer", async () => {
    const a = att.saveAttachment("c:\\proj", "scan.pdf", blankPdf());
    await expect(att.convert(a.path)).rejects.toThrow(/no text layer/);
  });

  it("converts a Word file to Markdown with headings", async () => {
    const a = att.saveAttachment("c:\\proj", "spec.docx", docx(process.env.SWITCHBOARD_HOME!));
    const c = await att.convert(a.path);
    const md = fs.readFileSync(c.path, "utf8");
    expect(md).toContain("# Payment spec");
    expect(md).toContain("Retries back off after 2 seconds.");
  });

  it("only converts files it saved", async () => {
    const outside = path.join(os.tmpdir(), "outside.pdf");
    fs.writeFileSync(outside, textPdf(["x"]));
    await expect(att.convert(outside)).rejects.toThrow(/no longer exists/);
    await expect(att.convert(path.join(process.env.SWITCHBOARD_HOME!, "attachments", "..", "config.json"))).rejects.toThrow();
  });
});
