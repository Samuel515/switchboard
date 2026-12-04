// Pre-send hints. Plain rules, never blocking; each can be muted in settings.

export type AttachmentInfo = { name: string; kind: "image" | "pdf" | "docx" | "text" | "other"; converted?: boolean };

export type Check = { id: string; message: string; action?: "convert" };

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
const VAGUE = /\b(fix (it|this|that)|make it (better|work|nicer)|it'?s (broken|not working)|doesn'?t work|the (bug|issue|problem))\b/i;
const NAMES_SOMETHING = /@\S|[\w-]+\.(tsx?|jsx?|py|go|rs|java|kt|swift|css|scss|html|svelte|vue|md|json|ya?ml|sql|php|rb|cs)\b|\bline \d+|[\\/][\w.-]+[\\/]/i;
const VISUAL = /\b(screenshot|image|design|mock-?up|figma|looks (off|wrong|weird|bad)|layout|spacing|alignment|misaligned|overlap)\b/i;
const LOGISH = /^\s*(at\s+\S+|\[?\d{2}:\d{2}:\d{2}|[A-Z][a-zA-Z]*(Error|Exception)\b|Traceback|File ".*", line \d+|\s*\^+\s*$|(INFO|WARN|ERROR|DEBUG)\b)/;
const DONE_WHEN = /\bdone when\b|\bdone means\b|\bacceptance\b|\bsuccess (is|means)\b|##\s*done/i;

export const CHECKS: { id: string; label: string }[] = [
  { id: "vague", label: "Short request that doesn't name a file" },
  { id: "image", label: "Mentions a design or screenshot with nothing attached" },
  { id: "bigpaste", label: "Long pasted log" },
  { id: "donewhen", label: "Long prompt without \"Done when\"" },
  { id: "convert", label: "PDF or Word file that could be Markdown" },
];

export function runChecks(text: string, attachments: AttachmentInfo[], muted: string[] = []): Check[] {
  const out: Check[] = [];
  const t = text.trim();
  if (!t && !attachments.length) return out;
  const n = words(t);
  if (n > 0 && n < 15 && VAGUE.test(t) && !NAMES_SOMETHING.test(t) && !attachments.length) {
    out.push({ id: "vague", message: "Name the file or component, so Claude doesn't have to search for it." });
  }
  if (VISUAL.test(t) && !attachments.some((a) => a.kind === "image" || a.kind === "pdf")) {
    out.push({ id: "image", message: "Attach the screenshot or design?" });
  }
  const lines = t.split("\n");
  if (lines.length > 200 && lines.filter((l) => LOGISH.test(l)).length > 20) {
    out.push({ id: "bigpaste", message: `That's ${lines.length} lines of log. Trim it to the failing part? Long pastes fill context.` });
  }
  if (n > 80 && !DONE_WHEN.test(t)) out.push({ id: "donewhen", message: "Add what \"done\" looks like?" });
  if (attachments.some((a) => (a.kind === "pdf" || a.kind === "docx") && !a.converted)) {
    out.push({ id: "convert", message: "Convert the document to Markdown? It usually costs far fewer tokens.", action: "convert" });
  }
  return out.filter((c) => !muted.includes(c.id));
}

/** Values tips are matched against. */
export type TipVars = Record<string, number | string>;

export type Tip = { id: string; when: { key: string; op: string; value: string }[]; text: string };

export function tipMatches(t: Tip, v: TipVars): boolean {
  return t.when.every(({ key, op, value }) => {
    const have = v[key];
    if (have === undefined) return false;
    if (op === "==") return String(have) === value;
    const a = Number(have);
    const b = Number(value);
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return op === ">=" ? a >= b : op === "<=" ? a <= b : op === ">" ? a > b : a < b;
  });
}

const REPEAT = /still (not|doesn'?t|isn'?t|broken|failing|the same)|not working|same (error|issue|problem)|didn'?t (work|fix)|again\b/i;

/** Tip inputs from what's on screen: no extra requests, no model calls. */
export function tipVars(o: { contextPct: number; prompts: string[]; edits: number; draft: string; attachments: AttachmentInfo[] }): TipVars {
  const last3 = o.prompts.slice(-3);
  const d = o.draft;
  return {
    context: Math.round(o.contextPct),
    prompts: o.prompts.length,
    repeated: last3.filter((p) => REPEAT.test(p)).length,
    edits: o.edits,
    vague: d && words(d) < 15 && VAGUE.test(d) && !NAMES_SOMETHING.test(d) ? 1 : 0,
    uiwords: VISUAL.test(d) && !o.attachments.some((a) => a.kind === "image") ? 1 : 0,
    longprompt: words(d) > 80 && !DONE_WHEN.test(d) ? 1 : 0,
    bigpaste: d.split("\n").length > 200 ? 1 : 0,
    attachment: o.attachments.find((a) => a.kind === "pdf" || a.kind === "docx")?.kind ?? "",
  };
}

/** Context window for a model, from the settings table: first substring match, then "default". */
export function windowFor(model: string | null | undefined, table: Record<string, number>): number {
  const m = (model ?? "").toLowerCase();
  for (const [k, v] of Object.entries(table)) if (k !== "default" && m.includes(k.toLowerCase())) return v;
  return table.default ?? 200_000;
}
