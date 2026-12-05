import { loadPdfJs, MarkdownView, parseLinktext, Plugin, TFile } from "obsidian";
import { pdfCitationTarget } from "./citations";
import { tr } from "./locale";
import type { Notes, Rect } from "./notes";

type PdfPage = {
  getViewport(options: { scale: number }): {
    width: number;
    height: number;
    convertToViewportRectangle(rect: Rect): number[];
  };
  render(options: {
    canvasContext: CanvasRenderingContext2D;
    viewport: ReturnType<PdfPage["getViewport"]>;
    transform: number[];
  }): { promise: Promise<void> };
};
type PdfJs = {
  getDocument(options: { data: ArrayBuffer }): {
    promise: Promise<{ numPages: number; getPage(page: number): Promise<PdfPage> }>;
    destroy(): Promise<void>;
  };
};

function editorLink(view: MarkdownView, link: HTMLElement): string | undefined {
  const editor = view.editor as MarkdownView["editor"] & { cm?: { dom: HTMLElement; posAtDOM(node: Node): number } };
  if (!editor.cm?.dom.contains(link)) return;
  const offset = editor.cm.posAtDOM(link);
  const { line, ch } = editor.offsetToPos(offset);
  for (const match of editor.getLine(line).matchAll(/\[\[([^|\]]+)(?:\|[^\]]+)?\]\]/g)) {
    if (ch >= match.index && ch < match.index + match[0].length) return match[1];
  }
  const file = view.file;
  if (!file) return;
  const cache = view.app.metadataCache.getFileCache(file);
  return cache?.links?.find(({ position }) => position.start.offset <= offset && offset < position.end.offset)?.link;
}

async function renderCrop(file: TFile, pageNumber: number, rect: Rect, canvas: HTMLCanvasElement,
  bytes: (file: TFile) => Promise<ArrayBuffer>, signal: AbortSignal): Promise<void> {
  const [pdfjs, data] = await Promise.all([loadPdfJs() as Promise<PdfJs>, bytes(file)]);
  if (signal.aborted) return;
  const task = pdfjs.getDocument({ data });
  const dispose = () => task.destroy().catch(() => {});
  const abort = () => { void dispose(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const pdf = await task.promise;
    if (pageNumber > pdf.numPages || signal.aborted) return;
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
    const left = Math.max(0, Math.min(x1, x2));
    const top = Math.max(0, Math.min(y1, y2));
    const width = Math.min(viewport.width, Math.max(x1, x2)) - left;
    const height = Math.min(viewport.height, Math.max(y1, y2)) - top;
    const view = canvas.win;
    const cssScale = Math.min((Math.min(520, view.innerWidth - 38)) / width, (view.innerHeight * 0.64) / height, 3);
    const context = canvas.getContext("2d");
    if (width <= 0 || height <= 0 || cssScale <= 0 || !context || signal.aborted) return;
    const scale = cssScale * Math.min(2, view.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.ceil(width * scale));
    canvas.height = Math.max(1, Math.ceil(height * scale));
    canvas.style.width = Math.ceil(width * cssScale) + "px";
    canvas.style.height = Math.ceil(height * cssScale) + "px";
    await page.render({ canvasContext: context, viewport, transform: [scale, 0, 0, scale, -left * scale, -top * scale] }).promise;
  } finally {
    signal.removeEventListener("abort", abort);
    if (!signal.aborted) await dispose();
  }
}

export function installRectanglePreviews(plugin: Plugin, notes: Notes): void {
  const { app } = plugin;
  const sourcePaths = new WeakMap<Element, string>();
  plugin.registerMarkdownPostProcessor((element, context) => {
    for (const link of element.querySelectorAll("a.internal-link")) sourcePaths.set(link, context.sourcePath);
  });
  const windows = new Map<Window, () => void>();
  const attach = (win: Window) => {
    if (windows.has(win)) return;
    const doc = win.document;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let anchor: HTMLElement | undefined;
    let element: HTMLElement | undefined;
    let pending: AbortController | undefined;
    let lastCrop: { file: TFile; key: string; canvas: HTMLCanvasElement } | undefined;
    let timer = 0;
    const clear = () => {
      win.clearTimeout(timer);
      anchor = undefined;
      pending?.abort();
      pending = undefined;
      element?.remove();
      element = undefined;
    };
    const enter = (event: Event) => {
      const target = event.target as Element | null;
      const link = target?.closest?.<HTMLElement>("a.internal-link, .cm-hmd-internal-link");
      if (link === anchor) return;
      clear();
      if (!link) return;
      const view = app.workspace.getLeavesOfType("markdown").find(({ view }) => view.containerEl.contains(link))?.view;
      const markdown = view instanceof MarkdownView ? view : undefined;
      const linktext = link.getAttribute("data-href") ?? link.getAttribute("href") ?? (markdown && editorLink(markdown, link));
      if (!linktext?.includes("#")) return;
      const { path, subpath } = parseLinktext(linktext);
      const block = /^#\^(anno-[\da-f-]+)$/i.exec(subpath);
      const direct = pdfCitationTarget(subpath);
      if (!block && !direct?.rects?.[0]) return;
      const source = sourcePaths.get(link) ?? markdown?.file?.path;
      if (!source) return;
      const destination = path ? app.metadataCache.getFirstLinkpathDest(path, source) : app.vault.getFileByPath(source);
      if (!destination) return;
      const mark = block ? notes.findBlock(destination, block[1]) : undefined;
      const area = mark?.kind === "rectangle" ? mark.areas[0]
        : destination.extension.toLowerCase() === "pdf" ? direct : undefined;
      const rect = area?.rects?.[0];
      const pdf = mark ? app.vault.getFileByPath(mark.pdf) : destination;
      if (!pdf || !area || !rect) return;
      anchor = link;
      timer = win.setTimeout(() => {
        if (!link.isConnected) return;
        const controller = new AbortController();
        pending = controller;
        const popup = doc.body.createDiv({ cls: "pmn-note-preview pmn-rectangle-preview", attr: {
          role: "tooltip", "aria-label": tr("PDF rectangle preview", "PDF 框选预览"),
        } });
        popup.hidden = true;
        element = popup;
        const key = [pdf.stat.mtime, pdf.stat.size, area.page, ...rect, win.innerWidth, win.innerHeight, win.devicePixelRatio].join(",");
        const cached = lastCrop?.file === pdf && lastCrop.key === key ? lastCrop.canvas : undefined;
        const canvas = cached ?? popup.createEl("canvas", { attr: { width: "0", height: "0" } });
        if (cached) popup.append(cached);
        const drawing = cached ? Promise.resolve()
          : renderCrop(pdf, area.page, rect, canvas, (file) => app.vault.readBinary(file), controller.signal);
        void drawing.then(() => {
          if (controller.signal.aborted) return;
          if (!canvas.width || !link.isConnected) { clear(); return; }
          lastCrop = { file: pdf, key, canvas };
          popup.hidden = false;
          const bounds = link.getBoundingClientRect();
          const top = bounds.bottom + 8 + popup.offsetHeight < win.innerHeight
            ? bounds.bottom + 8 : bounds.top - popup.offsetHeight - 8;
          popup.setCssProps({
            left: Math.max(8, Math.min(bounds.left, win.innerWidth - popup.offsetWidth - 8)) + "px",
            top: Math.max(8, top) + "px",
          });
        }).catch(() => { if (!controller.signal.aborted) clear(); });
      }, 350);
    };
    doc.addEventListener("pointerover", enter, options);
    doc.addEventListener("focusin", enter, options);
    const leave = (event: FocusEvent | PointerEvent) => {
      if (anchor?.contains(event.target as Node) && !anchor.contains(event.relatedTarget as Node | null)) clear();
    };
    doc.addEventListener("pointerout", leave, options);
    doc.addEventListener("focusout", leave, options);
    doc.addEventListener("scroll", clear, { ...options, capture: true });
    win.addEventListener("resize", clear, options);
    doc.addEventListener("keydown", (event) => { if (event.key === "Escape") clear(); }, options);
    windows.set(win, () => {
      clear();
      listeners.abort();
      windows.delete(win);
    });
  };
  attach(window);
  app.workspace.iterateAllLeaves((leaf) => attach(leaf.view.containerEl.win));
  plugin.registerEvent(app.workspace.on("window-open", (_workspaceWindow, win) => attach(win)));
  plugin.registerEvent(app.workspace.on("window-close", (_workspaceWindow, win) => windows.get(win)?.()));
  plugin.register(() => { for (const close of windows.values()) close(); });
}
