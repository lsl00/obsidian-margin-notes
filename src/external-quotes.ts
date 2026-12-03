import type { ReferenceCache } from "obsidian";

export type QuotedNote = { start: number; note: string; quote: string };

const quoted = /^[ \t]*>[ \t]?/;
const callout = /^\[![\w-]+(?:\|[^\]]*)?\][+-]?\s*/i;

// Obsidian has already parsed the links. The Markdown here supplies the enclosing
// quote and its commentary, not the link syntax or PDF destination.
export function quotedNote(lines: string[], ref: ReferenceCache, references: ReferenceCache[]): QuotedNote | undefined {
  const at = ref.position.start.line;
  let first = at;
  let last = at;
  if (quoted.test(lines[at] ?? "")) {
    while (first > 0 && quoted.test(lines[first - 1])) first--;
    while (last + 1 < lines.length && quoted.test(lines[last + 1])) last++;
    // Adjacent callouts can share a physical quote block.
    for (let i = first; i <= at; i++) {
      if (callout.test(lines[i].replace(quoted, ""))) first = i;
    }
    for (let i = at + 1; i <= last; i++) {
      if (callout.test(lines[i].replace(quoted, ""))) { last = i - 1; break; }
    }
  } else {
    // Copy as quote puts the citation alone below the Markdown blockquote.
    const sourceLine = references.filter((item) => item.position.start.line === at)
      .reduce((line, item) => line.replace(item.original, ""), lines[at] ?? "");
    if (!/^[\s·,;()]*$/.test(sourceLine)) return;
    first--;
    if (first >= 0 && !lines[first].trim()) first--;
    if (first < 0 || !quoted.test(lines[first])) return;
    last = first;
    while (first > 0 && quoted.test(lines[first - 1])) first--;
  }

  const body = lines.slice(first, last + 1).map((line, index) => {
    let text = line.replace(quoted, "");
    for (const item of references) {
      if (item.position.start.line === first + index) text = text.replace(item.original, "");
    }
    return /^\s*[·,;()]*\s*$/.test(text) ? "" : text;
  });
  const isCallout = callout.test(body[0]);
  if (isCallout) body.shift();

  // In Quote in Callout, the copied excerpt opens the callout as a nested
  // quote. Leave later blockquotes and fenced Markdown in the user's note.
  const start = body.findIndex((line) => line.trim());
  if (isCallout && start >= 0 && quoted.test(body[start])) {
    let end = start;
    while (end < body.length && quoted.test(body[end])) end++;
    const quote = body.slice(start, end).map((line) => line.replace(quoted, "")).join("\n").trim();
    const note = body.slice(end).join("\n").trim();
    return note || quote ? { start: first, note: note || quote, quote: note ? quote : "" } : undefined;
  }
  const note = body.join("\n").trim();
  return note ? { start: first, note, quote: "" } : undefined;
}
