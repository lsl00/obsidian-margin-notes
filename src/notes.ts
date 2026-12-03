import { App, parseYaml, TFile } from "obsidian";
import { tr } from "./locale";

export const folder = "PDF Annotations";
const suffix = ".annotations.md";
export type Rect = [number, number, number, number];
export type Area = { page: number; rects: Rect[] };
export type Mark = {
  pdf: string;
  kind: "highlight" | "rectangle";
  areas: Area[];
  color: string;
  border: "solid" | "dashed";
  quote: string;
  note: string;
};
export type SavedMark = Mark & { file: TFile; id: string; raw: string };

type Header = { source: string; length: number };

type Block = {
  id: string;
  start: number;
  raw: string;
  mark: Mark;
};

const frontmatter = /^---\r?\n([\s\S]+?)\r?\n---(?:\r?\n|$)/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function isRect(value: unknown): value is Rect {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)
    && value[0] < value[2] && value[1] < value[3];
}

function isArea(value: unknown): value is Area {
  return isObject(value) && typeof value.page === "number" && Number.isSafeInteger(value.page)
    && value.page > 0 && Array.isArray(value.rects) && value.rects.length > 0
    && value.rects.every(isRect);
}

function documentHeader(raw: string): Header | undefined {
  const match = frontmatter.exec(raw);
  if (!match) return;

  try {
    const fields: unknown = parseYaml(match[1]);
    if (!isObject(fields) || fields["pdf-margin-notes"] !== 2 || typeof fields.source !== "string") return;
    const link = /^\[\[([^#|]+\.pdf)(?:\|[^\]]+)?\]\]$/i.exec(fields.source);
    if (link) return { source: link[1], length: match[0].length };
  } catch {
    return;
  }
}

function decodeMark(metadata: string, pdf: string, note: string): Mark | undefined {
  let fields: unknown;
  try {
    fields = JSON.parse(metadata);
  } catch {
    return;
  }
  if (!isObject(fields)) return;

  const { kind, areas, color, border, quote } = fields;
  if ((kind !== "highlight" && kind !== "rectangle") || !Array.isArray(areas)
    || !areas.length || !areas.every(isArea) || typeof color !== "string"
    || !/^#[\da-f]{6}$/i.test(color) || (border !== "solid" && border !== "dashed")
    || typeof quote !== "string") return;

  if (kind === "rectangle" && (areas.length !== 1 || areas[0].rects.length !== 1)) return;
  return { pdf, kind, areas, color, border, quote, note };
}

function blocks(raw: string, header: Header): Block[] {
  const result: Block[] = [];
  const pattern = /^<!-- pmn:(anno-[\da-f-]+) (.+) -->\r?\n[^\r\n]*\r?\n\r?\n([\s\S]*?)\r?\n\r?\n<!-- \/pmn:\1 -->\r?$/gm;
  // Start at the end of frontmatter so user properties cannot be parsed as marks.
  pattern.lastIndex = header.length;
  for (const match of raw.matchAll(pattern)) {
    const mark = decodeMark(match[2], header.source, match[3]);
    if (mark) result.push({ id: match[1], start: match.index, raw: match[0], mark });
  }
  return result;
}

function sourceProperty(pdf: string): string {
  return "source: " + JSON.stringify("[[" + pdf + "]]");
}

function caption(mark: Mark, id: string): string {
  const page = mark.areas[0].page;
  const pageText = tr("Page " + page, "第 " + page + " 页");
  const kind = mark.kind === "rectangle" ? tr("Rectangle", "矩形") : tr("Highlight", "文字高亮");
  return "[[" + mark.pdf + "#page=" + page + "|" + pageText + "]] · " + kind + " ^" + id;
}

function encodeBlock(mark: Mark, id: string): string {
  const { kind, areas, color, border, quote } = mark;
  const metadata = JSON.stringify({ kind, areas, color, border, quote }).replaceAll("-->", "--\\u003e");
  return [
    "<!-- pmn:" + id + " " + metadata + " -->",
    caption(mark, id),
    "",
    mark.note,
    "",
    "<!-- /pmn:" + id + " -->",
  ].join("\n");
}

function encodeDocument(mark: Mark, id: string): string {
  return [
    "---", "pdf-margin-notes: 2", sourceProperty(mark.pdf), "---", "", encodeBlock(mark, id), "",
  ].join("\n");
}

export function isNotePath(path: string): boolean {
  return path.startsWith(folder + "/") && path.endsWith(suffix)
    && !path.slice(folder.length + 1).includes("/");
}

export function blockLink(mark: SavedMark): string {
  return "[[" + mark.file.path.slice(0, -3) + "#^" + mark.id + "]]";
}

async function filenameStem(file: TFile): Promise<string> {
  const encoder = new TextEncoder();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(file.path)));
  const fingerprint = Array.from(hash.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
  let label = "";
  for (const character of file.basename) {
    if (encoder.encode(label + character).byteLength > 190) break;
    label += character;
  }
  return label.trimEnd() + "--" + fingerprint;
}

type BookNotes = { source: string; raw: string; marks: SavedMark[] };

export class Notes {
  private books = new Map<TFile, BookNotes>();
  private reads = new Map<TFile, symbol>();
  private pendingSaves = new Map<TFile, Promise<void>>();
  private ready = Promise.resolve();

  constructor(private app: App, private changed: () => void) {}

  load(): Promise<void> {
    const files = this.app.vault.getMarkdownFiles().filter((file) => isNotePath(file.path));
    this.ready = Promise.all(files.map((file) => this.read(file))).then(() => {});
    return this.ready;
  }

  forPdf(path: string): SavedMark[] {
    return [...this.books].flatMap(([file, book]) =>
      this.resolvePdf(book.source, file)?.path === path ? book.marks.map((mark) => ({ ...mark, pdf: path })) : [],
    ).sort((a, b) => a.areas[0].page - b.areas[0].page
        || b.areas[0].rects[0][3] - a.areas[0].rects[0][3]
        || a.id.localeCompare(b.id));
  }

  async read(file: TFile): Promise<void> {
    if (!isNotePath(file.path)) {
      this.remove(file);
      return;
    }
    const read = Symbol();
    this.reads.set(file, read);
    let raw: string;
    try {
      raw = await this.app.vault.read(file);
    } catch (error) {
      if (this.reads.get(file) !== read) return;
      this.reads.delete(file);
      throw error;
    }
    if (this.reads.get(file) !== read) return;
    this.reads.delete(file);
    if (this.books.get(file)?.raw === raw) return;

    const header = documentHeader(raw);
    if (!header) {
      this.remove(file);
      return;
    }
    const marks = blocks(raw, header).map(({ mark, id, raw }) => ({ ...mark, file, id, raw }));
    this.books.set(file, { source: header.source, raw, marks });
    this.changed();
  }

  remove(file: TFile): void {
    this.reads.delete(file);
    if (this.books.delete(file)) this.changed();
  }

  async save(mark: Mark, existing?: SavedMark): Promise<string> {
    if (existing) {
      await this.updateBlock(existing, (pdf) => encodeBlock({ ...mark, pdf }, existing.id));
      return existing.id;
    }

    await this.ready;
    const vault = this.app.vault;
    const pdf = vault.getFileByPath(mark.pdf);
    if (!pdf) throw new Error(tr("Reopen the PDF before annotating it.", "请重新打开 PDF 后再标注。"));
    const id = "anno-" + crypto.randomUUID();
    const earlier = this.pendingSaves.get(pdf) ?? Promise.resolve();
    // Vault.create can race when two editors create a PDF's first note.
    const write = earlier.catch(() => {}).then(() => this.saveNew(pdf, mark, id));
    this.pendingSaves.set(pdf, write);
    try {
      await write;
      return id;
    } finally {
      if (this.pendingSaves.get(pdf) === write) this.pendingSaves.delete(pdf);
    }
  }

  private async saveNew(pdf: TFile, mark: Mark, id: string): Promise<void> {
    const vault = this.app.vault;
    for (const [file, book] of this.books) {
      if (this.resolvePdf(book.source, file) !== pdf) continue;
      await this.append(file, pdf, mark, id);
      return;
    }

    const stem = await filenameStem(pdf);
    if (!vault.getFolderByPath(folder)) {
      try {
        await vault.createFolder(folder);
      } catch (error) {
        if (!vault.getFolderByPath(folder)) throw error;
      }
    }
    for (let index = 1; ; index++) {
      const label = index === 1 ? stem : stem + "-" + index;
      const path = folder + "/" + label + suffix;
      const destination = vault.getAbstractFileByPath(path);
      if (destination instanceof TFile) {
        const current = documentHeader(await vault.read(destination));
        if (!current || this.resolvePdf(current.source, destination) !== pdf) continue;
        await this.append(destination, pdf, mark, id);
        return;
      }
      if (destination) continue;

      let created: TFile;
      try {
        created = await vault.create(path, encodeDocument({ ...mark, pdf: pdf.path }, id));
      } catch (error) {
        if (vault.getAbstractFileByPath(path)) {
          // Another editor may have created this PDF's first note concurrently.
          index--;
          continue;
        }
        throw error;
      }
      await this.read(created);
      return;
    }
  }

  private async append(file: TFile, pdf: TFile, mark: Mark, id: string): Promise<void> {
    await this.app.vault.process(file, (raw) => {
      const header = documentHeader(raw);
      if (!header || this.resolvePdf(header.source, file) !== pdf) {
        throw new Error(tr("The PDF note changed. Reopen the PDF before annotating it.", "PDF 批注文件已变化，请重新打开 PDF 后再标注。"));
      }
      const separator = raw.endsWith("\n") ? "\n" : "\n\n";
      return raw + separator + encodeBlock({ ...mark, pdf: pdf.path }, id) + "\n";
    });
    await this.read(file);
  }

  async delete(mark: SavedMark): Promise<void> {
    await this.updateBlock(mark, () => "");
  }

  private async updateBlock(existing: SavedMark, replace: (pdf: string) => string): Promise<void> {
    await this.app.vault.process(existing.file, (raw) => {
      const header = documentHeader(raw);
      const record = header && blocks(raw, header).find((block) => block.id === existing.id);
      if (!header || !record || record.raw !== existing.raw) {
        throw new Error(tr("This annotation changed. Reopen it before editing.", "这条标注已更新，请重新打开后再操作。"));
      }
      return raw.slice(0, record.start) + replace(this.resolvePdf(header.source, existing.file)?.path ?? header.source) + raw.slice(record.start + record.raw.length);
    });
    await this.read(existing.file);
  }

  private resolvePdf(source: string, file: TFile): TFile | null {
    return this.app.metadataCache.getFirstLinkpathDest(source, file.path);
  }
}
