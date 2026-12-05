import type { ReferenceCache } from "obsidian";

export type QuotedNote = { start: number; note: string; quote: string };

const quoted = /^[ \t]*>[ \t]?/;
const callout = /^\[![\w-]+(?:\|[^\]]*)?\][+-]?\s*/i;
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;

// Obsidian has already parsed the links. The Markdown here supplies the enclosing
// quote and its commentary, not the link syntax or PDF destination.
export function quoteReader(lines: string[], references: ReferenceCache[]): (line: number) => QuotedNote | undefined {
  const linksByLine = new Map<number, ReferenceCache[]>();
  for (const ref of references) {
    const line = ref.position.start.line;
    const links = linksByLine.get(line) ?? [];
    links.push(ref);
    linksByLine.set(line, links);
  }
  for (const links of linksByLine.values()) {
    links.sort((a, b) => b.position.start.col - a.position.start.col);
  }
  const stripLinks = (line: number) => {
    let text = lines[line] ?? "";
    for (const { original, position: { start, end } } of linksByLine.get(line) ?? []) {
      if (start.line === end.line && text.slice(start.col, end.col) === original) {
        text = text.slice(0, start.col) + text.slice(end.col);
      }
    }
    return text;
  };
  const results = new Map<number, QuotedNote | undefined>();
  return (line) => {
    if (!results.has(line)) results.set(line, quotedNote(lines, line, stripLinks));
    return results.get(line);
  };
}

function quotedNote(lines: string[], at: number, stripLinks: (line: number) => string): QuotedNote | undefined {
  let first = at;
  let last = at;
  if (quoted.test(lines[at] ?? "")) {
    while (first > 0 && quoted.test(lines[first - 1])) first--;
    while (last + 1 < lines.length && quoted.test(lines[last + 1])) last++;
    // Adjacent callouts can share a quote block. A callout inside a code fence is literal text.
    let delimiter: string | undefined;
    for (let i = first; i <= last; i++) {
      const content = lines[i].replace(quoted, "");
      const match = fence.exec(content);
      if (delimiter) {
        if (match && match[1][0] === delimiter[0] && match[1].length >= delimiter.length && !match[2].trim()) delimiter = undefined;
      } else if (match) {
        delimiter = match[1];
      } else if (callout.test(content)) {
        if (i > at) { last = i - 1; break; }
        first = i;
      }
    }
  } else {
    // Copy as quote puts the citation alone below the Markdown blockquote.
    if (!/^[\s·,;()]*$/.test(stripLinks(at))) return;
    first--;
    if (first >= 0 && !lines[first].trim()) first--;
    if (first < 0 || !quoted.test(lines[first])) return;
    last = first;
    while (first > 0 && quoted.test(lines[first - 1])) first--;
  }

  const body = lines.slice(first, last + 1).map((_line, index) => {
    const text = stripLinks(first + index).replace(quoted, "");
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
