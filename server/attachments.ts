// Files attached to a prompt: saved under ~/.switchboard/attachments/<project>/ and referenced
// in the prompt as @"<path>". PDF and DOCX can be converted to Markdown, which usually costs far
// fewer tokens than the original.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { dataDir } from "./paths.js";

export type Attachment = { path: string; name: string; size: number; kind: "image" | "pdf" | "docx" | "text" | "other" };

export type Converted = {
  path: string;
  chars: number;
  /** Rough: ~4 characters per token. */
  tokens: number;
  pages?: number;
  /** What the conversion can't keep. */
  warning?: string;
};

export class AttachmentError extends Error {}

const MAX = 50 * 1024 * 1024;

export function kindOf(name: string): Attachment["kind"] {
  const ext = path.extname(name).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if ([".txt", ".md", ".log", ".csv", ".json", ".xml", ".yml", ".yaml", ".html", ".ts", ".js", ".py", ".sql"].includes(ext)) return "text";
  return "other";
}

const safe = (s: string) => s.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "file";

export function saveAttachment(projectKey: string, name: string, data: Buffer): Attachment {
  if (!data.length) throw new AttachmentError("The file is empty.");
  if (data.length > MAX) throw new AttachmentError("Files over 50 MB can't be attached.");
  const folder = crypto.createHash("sha1").update(projectKey).digest("hex").slice(0, 12);
  const dir = path.join(dataDir(), "attachments", folder);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const file = path.join(dir, `${stamp}-${safe(name)}`);
  fs.writeFileSync(file, data);
  return { path: file, name, size: data.length, kind: kindOf(name) };
}

/** Only files Switchboard saved can be converted. */
function owned(file: string) {
  const root = path.resolve(dataDir(), "attachments") + path.sep;
  const p = path.resolve(file);
  if (!p.startsWith(root) || !fs.existsSync(p)) throw new AttachmentError("That attachment no longer exists.");
  return p;
}

const estimate = (chars: number) => Math.ceil(chars / 4);

export async function convert(file: string): Promise<Converted> {
  const p = owned(file);
  const kind = kindOf(p);
  let md: string;
  let pages: number | undefined;
  let warning: string | undefined;
  if (kind === "pdf") {
    const r = await pdfToMarkdown(fs.readFileSync(p));
    md = r.text;
    pages = r.pages;
    if (r.text.replace(/\s/g, "").length < 20 * r.pages) {
      throw new AttachmentError("This PDF has little or no text layer (probably scanned), so it can't be converted. Send the original instead.");
    }
    warning = "Images, charts and layout aren't kept. Send the original for design or diagram PDFs.";
  } else if (kind === "docx") {
    md = await docxToMarkdown(p);
    warning = "Images aren't kept.";
  } else if (kind === "text") {
    md = clean(fs.readFileSync(p, "utf8"));
  } else throw new AttachmentError("Only PDF, Word (.docx) and text files can be converted.");
  const out = p.replace(/\.[^.]+$/, "") + (kind === "text" ? ".clean.md" : ".md");
  fs.writeFileSync(out, md);
  return { path: out, chars: md.length, tokens: estimate(md.length), pages, warning };
}

async function pdfToMarkdown(data: Buffer): Promise<{ text: string; pages: number }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(data), useSystemFonts: true });
  const doc = await task.promise;
  const parts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let line = "";
    let lastY: number | null = null;
    const lines: string[] = [];
    for (const item of content.items as { str?: string; transform?: number[]; hasEOL?: boolean }[]) {
      if (typeof item.str !== "string") continue;
      const y = item.transform?.[5] ?? null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && line) {
        lines.push(line.trimEnd());
        line = "";
      }
      line += item.str;
      if (item.hasEOL) {
        lines.push(line.trimEnd());
        line = "";
      }
      lastY = y;
    }
    if (line) lines.push(line.trimEnd());
    parts.push(`<!-- page ${i} -->\n` + lines.join("\n").replace(/\n{3,}/g, "\n\n"));
  }
  const pages = doc.numPages;
  await task.destroy();
  return { text: clean(parts.join("\n\n")), pages };
}

async function docxToMarkdown(file: string): Promise<string> {
  const mammoth = (await import("mammoth")).default;
  const { value: html } = await mammoth.convertToHtml({ path: file }, { convertImage: mammoth.images.imgElement(async () => ({ src: "" })) });
  const Turndown = (await import("turndown")).default;
  const td = new Turndown({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  td.remove("img");
  return clean(td.turndown(html));
}

/** Drops decorative emoji and long runs of repeated symbols; trims trailing spaces. */
export function clean(s: string): string {
  return s
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
    .replace(/([=\-_*#~.•·])\1{5,}/g, "$1$1$1")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}
