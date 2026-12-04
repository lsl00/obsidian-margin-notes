import { App, parseYaml, TFile } from "obsidian";
import { tr } from "./locale";
import { annotationLabel, isTextStyle, TextStyle } from "./markup";

const suffix = ".annotations.md";
export type Rect = [number, number, number, number];
export type TextSelection = [startIndex: number, startOffset: number, endIndex: number, endOffset: number];
export type Area = { page: number; rects: Rect[]; selection?: TextSelection };
export const defaultBorderWidth = 2;

export function isBorderWidth(value: unknown): value is number {
  return typeof value === "number" && value >= 0.5 && value <= 12;
}

export type Mark = {
  pdf: string;
  kind: TextStyle | "rectangle";
  areas: Area[];
  color: string;
  border: "solid" | "dashed";
  borderWidth?: number;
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

export function isRect(value: unknown): value is Rect {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite)
    && value[0] < value[2] && value[1] < value[3]
    && Number.isFinite(value[2] - value[0]) && Number.isFinite(value[3] - value[1]);
}

export function isTextSelection(value: unknown): value is TextSelection {
  return Array.isArray(value) && value.length === 4
    && value.every((part) => Number.isSafeInteger(part) && part >= 0)
    && (value[0] < value[2] || (value[0] === value[2] && value[1] < value[3]));
}

function isArea(value: unknown): value is Area {
  return isObject(value) && typeof value.page === "number" && Number.isSafeInteger(value.page)
    && value.page > 0 && Array.isArray(value.rects) && value.rects.length > 0
    && value.rects.every(isRect) && (value.selection === undefined || isTextSelection(value.selection));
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

  const { kind, areas, color, border, borderWidth, quote } = fields;
  if ((!isTextStyle(kind) && kind !== "rectangle") || !Array.isArray(areas)
    || !areas.length || !areas.every(isArea) || typeof color !== "string"
    || !/^#[\da-f]{6}$/i.test(color) || (border !== "solid" && border !== "dashed")
    || typeof quote !== "string") return;

  if (kind === "rectangle" && (areas.length !== 1 || areas[0].rects.length !== 1)) return;
  return { pdf, kind, areas, color, border, borderWidth: isBorderWidth(borderWidth) ? borderWidth : undefined, quote, note };
}

function blocks(raw: string, header: Header): Block[] {
  const result: Block[] = [];
  const pattern = /^<!-- pmn:(anno-[\da-f-]+) (.+) -->\r?\n[^\r\n]*\r?\n\r?\n([\s\S]*?)\r?\n\r?\n<!-- \/pmn:\1 -->\r?$/gm;
  // Start at the end of frontmatter so user properties cannot be parsed as marks.
  pattern.lastIndex = header.length;
  let previous = header.length;
  let fence: string | undefined;
  for (const match of raw.matchAll(pattern)) {
    // Only Markdown between records can contain top-level examples. The body
    // of each accepted record remains an opaque payload, even with open fences.
    for (const line of raw.slice(previous, match.index).split(/\r?\n/)) {
      const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (!delimiter) continue;
      if (fence) {
        if (delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = undefined;
      } else {
        fence = delimiter[1];
      }
    }
    previous = match.index;
    if (fence) continue;
    const mark = decodeMark(match[2], header.source, match[3]);
    if (mark) {
      result.push({ id: match[1], start: match.index, raw: match[0], mark });
      previous += match[0].length;
    }
  }
  return result;
}

function sourceProperty(pdf: string): string {
  return "source: " + JSON.stringify("[[" + pdf + "]]");
}

function caption(mark: Mark, id: string): string {
  const page = mark.areas[0].page;
  const pageText = tr("Page " + page, "第 " + page + " 页");
  const kind = annotationLabel(mark.kind);
  return "[[" + mark.pdf + "#page=" + page + "|" + pageText + "]] · " + kind + " ^" + id;
}

function encodeBlock(mark: Mark, id: string): string {
  const { kind, areas, color, border, borderWidth, quote } = mark;
  const metadata = JSON.stringify({ kind, areas, color, border, borderWidth, quote }).replaceAll("-->", "--\\u003e");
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

function prefixFor(folder: string): string {
  return folder === "/" ? "" : folder + "/";
}

function isNotePath(path: string, folder: string): boolean {
  const prefix = prefixFor(folder);
  return path.startsWith(prefix) && path.endsWith(suffix) && !path.slice(prefix.length).includes("/");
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
  private writes = new Set<Promise<unknown>>();
  private moving?: Promise<number>;
  private destination?: string;

  constructor(private app: App, private folder: string, private changed: () => void) {}

  managesPath(path: string): boolean {
    return isNotePath(path, this.folder) || (this.destination !== undefined && isNotePath(path, this.destination));
  }

  load(): Promise<void> {
    const files = this.app.vault.getMarkdownFiles().filter((file) => isNotePath(file.path, this.folder));
    for (const file of this.books.keys()) {
      if (!isNotePath(file.path, this.folder)) this.remove(file);
    }
    const reads = files.map((file) => this.read(file));
    this.ready = Promise.allSettled(reads).then(() => {});
    return Promise.all(reads).then(() => {});
  }

  forPdf(path: string): SavedMark[] {
    return [...this.books].flatMap(([file, book]) =>
      this.resolvePdf(book.source, file)?.path === path ? book.marks.map((mark) => ({ ...mark, pdf: path })) : [],
    ).sort((a, b) => a.areas[0].page - b.areas[0].page
        || b.areas[0].rects[0][3] - a.areas[0].rects[0][3]
        || a.id.localeCompare(b.id));
  }

  findBlock(file: TFile, id: string): SavedMark | undefined {
    const book = this.books.get(file);
    const mark = book?.marks.find((item) => item.id === id);
    const pdf = book && this.resolvePdf(book.source, file);
    if (mark && pdf) return { ...mark, pdf: pdf.path };
  }

  async read(file: TFile): Promise<void> {
    if (!this.managesPath(file.path)) {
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

  save(mark: Mark, existing?: SavedMark): Promise<string> {
    return this.trackWrite(async () => {
      if (!existing) return this.saveMark(mark);
      await this.updateBlock(existing, (pdf) => encodeBlock({ ...mark, pdf }, existing.id));
      return existing.id;
    });
  }

  private async trackWrite<T>(action: () => Promise<T>): Promise<T> {
    await this.ready;
    while (this.moving) await this.moving.catch(() => {});
    const write = action();
    this.writes.add(write);
    try {
      return await write;
    } finally {
      this.writes.delete(write);
    }
  }

  private async saveMark(mark: Mark): Promise<string> {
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
    await this.ensureFolder(this.folder);
    for (let index = 1; ; index++) {
      const label = index === 1 ? stem : stem + "-" + index;
      const path = prefixFor(this.folder) + label + suffix;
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

  delete(mark: SavedMark): Promise<void> {
    return this.trackWrite(() => this.updateBlock(mark, () => ""));
  }

  async moveTo(folder: string, persist: () => Promise<void>): Promise<number> {
    if (this.moving) throw new Error(tr("An annotation move is already running.", "正在迁移批注。"));
    if (folder === this.folder) return 0;
    const moving = this.migrate(folder, persist);
    this.moving = moving;
    try {
      return await moving;
    } finally {
      this.moving = undefined;
    }
  }

  private async migrate(folder: string, persist: () => Promise<void>): Promise<number> {
    const { vault, fileManager } = this.app;
    await this.ready;
    await Promise.allSettled(this.writes);

    const moves: Array<{ file: TFile; from: string; to: string }> = [];
    const destinationPdfs = new Set<TFile>();
    const files = vault.getMarkdownFiles();
    for (const file of files) {
      if (!isNotePath(file.path, folder)) continue;
      const header = documentHeader(await vault.read(file));
      const pdf = header && this.resolvePdf(header.source, file);
      if (pdf) destinationPdfs.add(pdf);
    }
    for (const file of files) {
      if (!isNotePath(file.path, this.folder)) continue;
      const header = documentHeader(await vault.read(file));
      if (!header) continue;
      const to = prefixFor(folder) + file.name;
      if (vault.getAbstractFileByPath(to)) {
        throw new Error(tr("The destination already exists. ", "目标路径已存在。") + to);
      }
      const pdf = this.resolvePdf(header.source, file);
      if (pdf && destinationPdfs.has(pdf)) {
        throw new Error(tr("The destination already has annotations for this PDF. ", "目标目录已包含该 PDF 的批注。") + pdf.path);
      }
      moves.push({ file, from: file.path, to });
    }
    await this.ensureFolder(folder);
    this.destination = folder;
    try {
      for (const { file, from, to } of moves) {
        if (file.path !== from || vault.getAbstractFileByPath(to)) {
          throw new Error(tr("The annotations changed during the move. ", "迁移期间批注文件发生了变化。") + to);
        }
        await fileManager.renameFile(file, to);
      }
      await persist();
      this.folder = folder;
    } catch (error) {
      const remaining: string[] = [];
      for (const { file, from, to } of moves.reverse()) {
        if (file.path !== to) continue;
        try {
          if (vault.getAbstractFileByPath(from)) throw new Error(from);
          await fileManager.renameFile(file, from);
        } catch {
          remaining.push(file.path);
        }
      }
      if (remaining.length) {
        throw new Error(tr(
          "Some annotation files could not be moved back. ",
          "部分批注未能移回原目录。文件目前位于 ",
        ) + remaining.join(", "));
      }
      throw error;
    } finally {
      this.destination = undefined;
      for (const file of this.books.keys()) {
        if (!isNotePath(file.path, this.folder)) this.remove(file);
      }
    }
    await this.load();
    this.changed();
    return moves.length;
  }

  private async ensureFolder(folder: string): Promise<void> {
    if (folder === "/") return;
    const vault = this.app.vault;
    let path = "";
    for (const part of folder.split("/")) {
      path = path ? path + "/" + part : part;
      if (vault.getFolderByPath(path)) continue;
      try {
        await vault.createFolder(path);
      } catch (error) {
        if (!vault.getFolderByPath(path)) throw error;
      }
    }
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
