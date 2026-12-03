import { App, CachedMetadata, Menu, Notice, parseLinktext, ReferenceCache, TFile } from "obsidian";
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
type Link = { path: string; line: number; target: Target | string };
export type Backlink = Target & { file: TFile; line: number; color: string };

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
  if (!/\.pdf$/i.test(path)) return;

  const params = new URLSearchParams(subpath.slice(1));
  const page = Number(params.get("page"));
  if (!Number.isSafeInteger(page) || page < 1) return;
  const selection = numbers(params.get("selection"));
  const rect = numbers(params.get("rect"));
  const requestedColor = params.get("color")?.toLowerCase() ?? "";
  const color = namedColors.get(requestedColor) ?? (/^#[\da-f]{6}$/.test(requestedColor) ? requestedColor : undefined);
  if (isTextSelection(selection)) return { path, line, target: { page, selection, color } };
  if (isRect(rect)) return { path, line, target: { page, rects: [rect], color } };
}

export class Backlinks {
  private references = new Map<TFile, Link[]>();

  constructor(private app: App) {}

  update(file: TFile, cache: CachedMetadata | null): boolean {
    if (file.extension !== "md") return false;
    const links: Link[] = [];
    for (const ref of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) {
      const link = parseReference(ref);
      if (link) links.push(link);
    }
    if (!links.length) return this.references.delete(file);
    this.references.set(file, links);
    return true;
  }

  remove(file: TFile): void {
    this.references.delete(file);
  }

  forPdf(pdf: TFile, marks: SavedMark[]): Backlink[] {
    const results: Backlink[] = [];
    const byId = new Map(marks.map((mark) => [mark.id, mark]));
    for (const [file, links] of this.references) {
      for (const { path, line, target } of links) {
        const destination = this.app.metadataCache.getFirstLinkpathDest(path, file.path);
        if (typeof target === "string") {
          const mark = byId.get(target);
          if (mark && destination === mark.file) {
            for (const { page, rects } of mark.areas) results.push({ file, line, page, rects, color: mark.color });
          }
        } else if (destination === pdf) {
          results.push({ ...target, file, line, color: target.color ?? colors[0].hex });
        }
      }
    }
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

export function citationMenu(button: HTMLElement, mark: Mark): void {
  const menu = new Menu();
  for (const { format, icon, label } of citationFormats) {
    menu.addItem((item) => item.setTitle(label()).setIcon(icon).onClick(() => copyCitation(button, mark, format)));
  }
  const bounds = button.getBoundingClientRect();
  menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, button.doc);
}
