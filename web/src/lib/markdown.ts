import { Marked } from "marked";
import DOMPurify from "dompurify";

const marked = new Marked({ gfm: true, breaks: false });
// What the user typed keeps its line breaks.
const typed = new Marked({ gfm: true, breaks: true });

// Transcripts hold arbitrary text, including HTML. Everything is sanitized.
export function md(src: string, o: { breaks?: boolean } = {}): string {
  const html = (o.breaks ? typed : marked).parse(src, { async: false }) as string;
  return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button", "iframe"], FORBID_ATTR: ["style"] });
}

// Links open in a new tab, never in the app.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});
