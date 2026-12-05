import { App, CachedMetadata, Menu, Notice, parseLinktext, ReferenceCache, TFile } from "obsidian";
import { iconButton } from "./controls";
import { quoteReader, type QuotedNote } from "./external-quotes";
import { tr } from "./locale";
import { Area, isRect, isTextSelection, Mark, Rect, SavedMark, TextSelection } from "./notes";

export const colors = [
  { name: "yellow", hex: "#ffd54f", label: () => tr("Yellow", "黄色") },
  { name: "green", hex: "#6bce87", label: () => tr("Green", "绿色") },
  { name: "blue", hex: "#72b8ff", label: () => tr("Blue", "蓝色") },
  { name: "pink", hex: "#ef91b8", label: () => tr("Pink", "粉色") },
  { name: "purple", hex: "#b49bf0", label: () => tr("Purple", "紫色") },
];

const namedColors = new Map(colors.map(({ name, hex }) => [name, hex]));
namedColors.set("red", "#ff8585");
namedColors.set("orange", "#ffac61");

export const citationFormats = [
  { format: "quote", icon: "quote", label: () => tr("Copy as quote", "复制为引用") },
  { format: "callout", icon: "message-square", label: () => tr("Copy as callout", "复制为 Callout") },
  { format: "nested", icon: "messages-square", label: () => tr("Copy as quote in callout", "复制为 Callout 内嵌引用") },
] as const;

type Format = typeof citationFormats[number]["format"];
type Target = { page: number; selection?: TextSelection; rects?: Rect[]; color?: string };
type Link = { path: string; line: number; target: Target | string; quoted?: QuotedNote; excerpt?: string; managed?: boolean };
type SourceLink = { file: TFile; link: Link };
export type ExternalNote = Mark & { id: string; file: TFile; sourceLine: number };
export type DisplayNote = SavedMark | ExternalNote;
export type CitationSource = { file: TFile; line: number; excerpt?: string };
export type Backlink = Target & CitationSource & {
  color: string;
  external?: ExternalNote;
  markId?: string;
  markPath?: string;
  managed?: boolean;
};

export function externalSource({ file, sourceLine }: ExternalNote): CitationSource {
  return { file, line: sourceLine };
}

function textSelectionsOverlap([a, b, c, d]: TextSelection, [e, f, g, h]: TextSelection): boolean {
  return (a < g || (a === g && b < h)) && (e < c || (e === c && f < d));
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.every((part, index) => Math.abs(part - b[index]) < 0.01);
}

function sameTextLine(a: Rect, b: Rect): boolean {
  // Compare the shorter dimension as well to avoid matching an adjacent line.
  const width = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const height = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (width <= 0 || height <= 0) return false;
  const smaller = Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]));
  return width * height >= smaller / 2;
}

export function sourcesForMark(mark: SavedMark, links: Backlink[], resolveRects?: (link: Backlink) => Rect[]): Backlink[] {
  const sources = new Map<string, Backlink>();
  for (const link of links) {
    if (link.managed || link.file === mark.file) continue;
    const matches = link.markId ? link.markId === mark.id && link.markPath === mark.file.path : mark.areas.some((area) => {
      if (area.page !== link.page) return false;
      if (mark.kind !== "rectangle" && link.selection) {
        if (area.selection) return textSelectionsOverlap(area.selection, link.selection);
        return resolveRects?.(link).some((rect) => area.rects.some((candidate) => sameTextLine(candidate, rect)));
      }
      return link.rects?.some((rect) => area.rects.some((candidate) => sameRect(candidate, rect)));
    });
    if (matches) sources.set(link.file.path + ":" + link.line, link);
  }
  return [...sources.values()].sort((a, b) => a.file.path.localeCompare(b.file.path) || a.line - b.line);
}

export function referencedNotes(backlinks: Backlink[]): ExternalNote[] {
  return [...new Set(backlinks.flatMap(({ external }) => external ? [external] : []))];
}

function numbers(value: string | null): number[] | undefined {
  if (!value) return;
  const fields = value.split(",");
  if (fields.length === 4 && fields.every((field) => field.trim() !== "")) return fields.map(Number);
}

function parseReference(ref: ReferenceCache): Link | undefined {
  const { path, subpath } = parseLinktext(ref.link);
  if (!path || !subpath) return;
  const line = ref.position.start.line;
  if (/^#\^anno-[\da-f-]+$/i.test(subpath)) return { path, line, target: subpath.slice(2) };
  const target = pdfCitationTarget(subpath);
  if (target) return { path, line, target };
}

export function pdfCitationTarget(subpath: string): Target | undefined {
  const params = new URLSearchParams(subpath.slice(1));
  const pageText = params.get("page");
  if (!pageText || !/^\d+$/.test(pageText)) return;
  const page = Number(pageText);
  if (!Number.isSafeInteger(page) || page < 1) return;
  const selection = numbers(params.get("selection"));
  const rect = numbers(params.get("rect"));
  const requestedColor = params.get("color")?.toLowerCase() ?? "";
  const color = namedColors.get(requestedColor) ?? (/^#[\da-f]{6}$/.test(requestedColor) ? requestedColor : undefined);
  if (isTextSelection(selection)) return { page, selection, color };
  if (isRect(rect)) return { page, rects: [rect], color };
}

export class Backlinks {
  private references = new Map<TFile, Link[]>();
  private destinations?: Map<TFile, SourceLink[]>;
  private noteIds = new WeakMap<TFile, number>();
  private nextNoteId = 0;

  constructor(private app: App, private changed: () => void) {}

  update(file: TFile, cache: CachedMetadata | null, data?: string): boolean {
    if (file.extension !== "md") return false;
    const links: Link[] = [];
    const parsed = [...(cache?.links ?? []), ...(cache?.embeds ?? [])]
      .flatMap((ref) => {
        const link = parseReference(ref);
        return link ? [{ ref, link }] : [];
      });
    const managed = cache?.frontmatter?.["pdf-margin-notes"] === 2;
    const lines = !managed ? data?.split(/\r?\n/) : undefined;
    const readQuote = lines
      ? quoteReader(lines, parsed.filter(({ link }) => typeof link.target !== "string").map(({ ref }) => ref))
      : undefined;
    for (const { link } of parsed) {
      link.managed = managed;
      if (typeof link.target !== "string") link.quoted = readQuote?.(link.line);
      if (lines) {
        link.excerpt = (link.quoted?.note || lines.slice(Math.max(0, link.line - 1), link.line + 2).join(" "))
          .replace(/!?\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_link, path: string, alias?: string) => alias ?? path.split("#")[0])
          .replace(/\s+/g, " ").trim().slice(0, 220);
      }
      links.push(link);
    }
    if (!links.length) {
      const removed = this.references.delete(file);
      if (removed) this.invalidateDestinations();
      return removed;
    }
    this.references.set(file, links);
    this.invalidateDestinations();
    if (data === undefined && !managed) {
      void this.app.vault.cachedRead(file).then((raw) => {
        if (this.references.get(file) === links && this.update(file, cache, raw)) this.changed();
      }).catch((error: unknown) => console.warn("PDF Margin Notes could not read a citation note", error));
    }
    return true;
  }

  remove(file: TFile): void {
    this.references.delete(file);
    this.invalidateDestinations();
  }

  invalidateDestinations(): void {
    this.destinations = undefined;
  }

  private byDestination(): Map<TFile, SourceLink[]> {
    if (this.destinations) return this.destinations;
    const index = new Map<TFile, SourceLink[]>();
    for (const [file, links] of this.references) {
      for (const link of links) {
        const destination = this.app.metadataCache.getFirstLinkpathDest(link.path, file.path);
        if (!destination) continue;
        const entries = index.get(destination);
        if (entries) entries.push({ file, link });
        else index.set(destination, [{ file, link }]);
      }
    }
    this.destinations = index;
    return index;
  }

  forPdf(pdf: TFile, marks: SavedMark[]): Backlink[] {
    const results: Backlink[] = [];
    const externalNotes = new Map<string, { note: ExternalNote; areas: Set<string> }>();
    const destinations = this.byDestination();
    for (const { file, link: { line, target, quoted, excerpt, managed } } of destinations.get(pdf) ?? []) {
      if (typeof target === "string") continue;
      const color = target.color ?? colors[0].hex;
      let external: ExternalNote | undefined;
      if (quoted) {
        let noteId = this.noteIds.get(file);
        if (noteId === undefined) {
          noteId = ++this.nextNoteId;
          this.noteIds.set(file, noteId);
        }
        const id = "quote:" + noteId + ":" + quoted.start;
        let entry = externalNotes.get(id);
        if (!entry) {
          const note: ExternalNote = { id, file, sourceLine: quoted.start, pdf: pdf.path, kind: "highlight",
            color, border: "solid", areas: [], note: quoted.note, quote: quoted.quote };
          entry = { note, areas: new Set() };
          externalNotes.set(id, entry);
        }
        external = entry.note;
        const area: Area = { page: target.page, rects: target.rects ?? [], selection: target.selection };
        const key = JSON.stringify(area);
        if (!entry.areas.has(key)) {
          entry.areas.add(key);
          external.areas.push(area);
        }
      }
      results.push({ ...target, file, line, color, external, excerpt, managed });
    }
    const marksByFile = new Map<TFile, Map<string, SavedMark>>();
    for (const mark of marks) {
      let byId = marksByFile.get(mark.file);
      if (!byId) {
        byId = new Map();
        marksByFile.set(mark.file, byId);
      }
      if (!byId.has(mark.id)) byId.set(mark.id, mark);
    }
    for (const [destination, byId] of marksByFile) {
      for (const { file, link: { line, target, excerpt, managed } } of destinations.get(destination) ?? []) {
        if (typeof target !== "string") continue;
        const mark = byId.get(target);
        if (!mark) continue;
        for (const { page, rects } of mark.areas) {
          results.push({ file, line, page, rects, color: mark.color, markId: mark.id, markPath: destination.path, excerpt, managed });
        }
      }
    }
    for (const { note } of externalNotes.values()) note.areas.sort((a, b) => a.page - b.page);
    return results;
  }
}

function sourceLinks(mark: Mark): string {
  const name = mark.pdf.split("/").pop()?.replace(/\.pdf$/i, "") ?? mark.pdf;
  const color = colors.find(({ hex }) => hex === mark.color)?.name ?? encodeURIComponent(mark.color);
  return mark.areas.flatMap((area: Area) => {
    const anchors = area.selection
      ? ["selection=" + area.selection.join(",")]
      : area.rects.map((rect) => "rect=" + rect.join(","));
    return anchors.map((anchor, index) => {
      const label = index === 0 ? name + " · " + tr("p. ", "第 ") + area.page + tr("", " 页") : tr("part ", "片段 ") + (index + 1);
      return "[[" + mark.pdf + "#page=" + area.page + "&" + anchor + "&color=" + color + "|" + label + "]]";
    });
  }).join(" · ");
}

function formatCitation(mark: Mark, format: Format): string {
  const source = sourceLinks(mark);
  const text = mark.quote.split(/\r?\n/);
  if (format === "quote") return (mark.quote ? text.map((line) => "> " + line).join("\n") + "\n\n" : "") + source;
  const title = "> [!quote] " + source;
  if (!mark.quote) return title + "\n> ";
  return [title, ...text.map((line) => (format === "nested" ? "> > " : "> ") + line), ...(format === "nested" ? ["> ", "> "] : [])].join("\n");
}

export function copyText(element: HTMLElement, text: string, success: string, copied?: () => void): void {
  void element.win.navigator.clipboard.writeText(text).then(
    () => {
      new Notice(success);
      copied?.();
    },
    () => new Notice(tr("Could not copy to the clipboard", "无法复制到剪贴板")),
  );
}

export function copyCitation(element: HTMLElement, mark: Mark, format: Format, copied?: () => void): void {
  copyText(element, formatCitation(mark, format), tr("PDF citation copied", "已复制 PDF 引用"), copied);
}

export function rectangleLinkButton(parent: HTMLElement, mark: Mark, getColor = () => mark.color): void {
  if (mark.kind !== "rectangle") return;
  iconButton(parent, "scan-line", tr("Copy rectangle coordinate link", "复制矩形坐标链接"), () =>
    copyText(parent, sourceLinks({ ...mark, color: getColor() }), tr("Rectangle link copied", "已复制矩形坐标链接")),
  );
}

export function sourceNoteButton(parent: HTMLElement, note: ExternalNote,
  open: (source: CitationSource) => void, showName = false,
): void {
  const title = tr("Open source note", "打开引用笔记") + " · " + note.file.path;
  const button = iconButton(parent, "external-link", title, () => open(externalSource(note)));
  if (showName) {
    button.addClass("pmn-source-note");
    button.createSpan({ text: note.file.basename });
  }
}

export function renderReferenceList(parent: HTMLElement, sources: CitationSource[],
  open: (source: CitationSource) => void,
): HTMLDetailsElement {
  const details = parent.createEl("details", { cls: "pmn-reference-list" });
  details.createEl("summary", { text: tr("Cited by " + sources.length, "引用来源（" + sources.length + "）") });
  for (const source of sources) {
    const link = details.createEl("button", { cls: "pmn-jump", text: source.file.basename, attr: { title: source.file.path, type: "button" } });
    link.addEventListener("click", () => open(source));
    if (source.excerpt) details.createEl("p", { text: source.excerpt });
  }
  return details;
}

export function citationMenu(button: HTMLElement, mark: Mark): void {
  const menu = new Menu();
  for (const { format, icon, label } of citationFormats) {
    menu.addItem((item) => item.setTitle(label()).setIcon(icon).onClick(() => copyCitation(button, mark, format)));
  }
  const bounds = button.getBoundingClientRect();
  menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, button.doc);
}
