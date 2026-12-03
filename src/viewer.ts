import { tr } from "./locale";
import { Notice, setIcon, setTooltip, WorkspaceLeaf } from "obsidian";
import { Area, Mark, Rect, SavedMark } from "./notes";

type Viewport = {
  width: number;
  height: number;
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportRectangle(rect: Rect): number[];
};

type PageView = { div: HTMLElement; viewport: Viewport };
type Viewer = {
  container: HTMLElement;
  getPageView(index: number): PageView | undefined;
  scrollPageIntoView(options: {
    pageNumber: number;
    destArray?: [null, { name: "XYZ" }, number, number, null];
  }): void;
  eventBus: {
    on(name: string, callback: () => void): void;
    off(name: string, callback: () => void): void;
  };
};

// Obsidian exposes the PDF view type but not the PDF.js viewer in its public API.
function getViewer(leaf: WorkspaceLeaf): Viewer | undefined {
  const view = leaf.view as { viewer?: { child?: { pdfViewer?: { pdfViewer?: Viewer } } } };
  const viewer = view.viewer?.child?.pdfViewer?.pdfViewer;
  return typeof viewer?.getPageView === "function" && viewer.eventBus ? viewer : undefined;
}

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };
type Drag = { page: number; id: number; start: Point; end: Point; preview: HTMLElement };

function onPage(rect: Box, canvas: DOMRect, viewport: Viewport): Rect | undefined {
  const left = Math.max(rect.left, canvas.left);
  const top = Math.max(rect.top, canvas.top);
  const right = Math.min(rect.right, canvas.right);
  const bottom = Math.min(rect.bottom, canvas.bottom);
  if (right <= left || bottom <= top) return;

  const point = (x: number, y: number) => viewport.convertToPdfPoint(
    (x - canvas.left) * viewport.width / canvas.width,
    (y - canvas.top) * viewport.height / canvas.height,
  );
  const [x1, y1] = point(left, top);
  const [x2, y2] = point(right, bottom);
  const round = (value: number) => Math.round(value * 100) / 100;
  const bounds: Rect = [
    round(Math.min(x1, x2)), round(Math.min(y1, y2)),
    round(Math.max(x1, x2)), round(Math.max(y1, y2)),
  ];
  return bounds[2] > bounds[0] && bounds[3] > bounds[1] ? bounds : undefined;
}

function displayBox(rect: Rect, page: PageView, canvas: DOMRect, origin: DOMRect): Box {
  const { viewport } = page;
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
  const x = (value: number) => canvas.left - origin.left + value * canvas.width / viewport.width;
  const y = (value: number) => canvas.top - origin.top + value * canvas.height / viewport.height;
  return { left: x(Math.min(x1, x2)), top: y(Math.min(y1, y2)), right: x(Math.max(x1, x2)), bottom: y(Math.max(y1, y2)) };
}

function setBox(element: HTMLElement, box: Box): void {
  element.setCssProps({
    left: box.left + "px",
    top: box.top + "px",
    width: (box.right - box.left) + "px",
    height: (box.bottom - box.top) + "px",
  });
}

export function iconButton(parent: HTMLElement, icon: string, label: string, action: () => void): HTMLButtonElement {
  const button = parent.createEl("button", { cls: "pmn-icon clickable-icon", attr: { type: "button", "aria-label": label } });
  setIcon(button, icon);
  setTooltip(button, label);
  button.addEventListener("click", action);
  return button;
}

export class Reader {
  private root: HTMLElement;
  private window: Window;
  private listeners = new AbortController();
  private mutation: MutationObserver;
  private resize: ResizeObserver;
  private viewer?: Viewer;
  private frame = 0;
  private toolbar?: HTMLElement;
  private rectangleButton?: HTMLButtonElement;
  private layers = new Map<HTMLElement, HTMLElement>();
  private filePath = "";
  private marks: SavedMark[] = [];
  private selectedId?: string;
  private drawing = false;
  private showMargin = true;
  private drag?: Drag;
  private events = ["pagesinit", "pagerendered", "scalechanging", "rotationchanging"];

  constructor(
    private leaf: WorkspaceLeaf,
    private callbacks: {
      create: (mark: Mark) => void;
      edit: (mark: SavedMark) => void;
      sidebar: () => void;
      activate: () => void;
    },
  ) {
    this.root = leaf.view.containerEl;
    this.window = this.root.win;
    this.mutation = new MutationObserver((records) => {
      if (records.some((record) => !this.isPluginElement(record.target))) this.schedule();
    });
    this.mutation.observe(this.root, { childList: true, subtree: true });
    this.resize = new ResizeObserver(this.schedule);
    this.resize.observe(this.root);

    const options = { capture: true, signal: this.listeners.signal };
    this.root.addEventListener("pointerdown", this.pointerDown, options);
    this.root.addEventListener("pointermove", this.pointerMove, options);
    this.root.addEventListener("pointerup", this.pointerUp, options);
    this.root.addEventListener("pointercancel", this.cancelDrawing, options);
    this.root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.drawing) this.setDrawing(false);
    }, options);
    this.schedule();
  }

  private isPluginElement(node: Node): boolean {
    return node.nodeType === 1 && !!(node as Element).closest(".pmn-layer, .pmn-toolbar");
  }

  setData(filePath: string, marks: SavedMark[], selectedId: string | undefined, showMargin: boolean): void {
    if (this.filePath !== filePath) this.setDrawing(false);
    this.filePath = filePath;
    this.marks = marks;
    this.selectedId = selectedId;
    this.showMargin = showMargin;
    this.schedule();
  }

  private schedule = (): void => {
    if (!this.frame) this.frame = this.window.requestAnimationFrame(this.render);
  };

  private bindViewer(viewer?: Viewer): void {
    if (this.viewer === viewer) return;
    if (this.viewer) {
      this.resize.unobserve(this.viewer.container);
      for (const name of this.events) this.viewer.eventBus.off(name, this.schedule);
    }
    this.viewer = viewer;
    if (viewer) {
      this.resize.observe(viewer.container);
      for (const name of this.events) viewer.eventBus.on(name, this.schedule);
    }
  }

  private setupToolbar(): void {
    const native = this.root.querySelector<HTMLElement>(".pdf-toolbar");
    if (!native || this.toolbar?.parentElement === native) return;
    this.toolbar?.remove();
    this.toolbar = native.createDiv("pmn-toolbar");
    const highlight = iconButton(this.toolbar, "highlighter", tr("Highlight selected PDF text", "高亮所选 PDF 文字"), () => {
      if (!this.highlight()) new Notice(tr("Select text in the PDF first.", "请先在 PDF 中选中文字。"));
    });
    highlight.addEventListener("pointerdown", (event) => event.preventDefault());
    this.rectangleButton = iconButton(this.toolbar, "square-dashed", tr("Draw a PDF rectangle", "绘制 PDF 矩形"), () => this.toggleRectangle());
    this.rectangleButton.setAttribute("aria-pressed", String(this.drawing));
    iconButton(this.toolbar, "panel-right", tr("Open PDF notes", "打开 PDF 笔记"), this.callbacks.sidebar);
  }

  private render = (): void => {
    this.frame = 0;
    this.bindViewer(getViewer(this.leaf));
    if (!this.viewer) return;
    this.setupToolbar();

    const existing = new Set(this.layers.keys());
    const byPage = new Map<number, Array<{ mark: SavedMark; area: Area }>>();
    for (const mark of this.marks) {
      for (const area of mark.areas) {
        const entries = byPage.get(area.page) ?? [];
        entries.push({ mark, area });
        byPage.set(area.page, entries);
      }
    }

    const scroller = this.viewer.container.getBoundingClientRect();
    for (const [number, entries] of byPage) {
      const page = this.viewer.getPageView(number - 1);
      const canvas = page?.div.querySelector(":scope > .canvasWrapper")?.getBoundingClientRect();
      if (!page || !canvas?.width || !canvas.height) continue;
      let layer = this.layers.get(page.div);
      if (!layer?.isConnected) {
        layer = page.div.createDiv("pmn-layer");
        this.layers.set(page.div, layer);
      }
      existing.delete(page.div);
      layer.empty();
      const origin = layer.getBoundingClientRect();
      const roomRight = scroller.right - canvas.right - 20;
      const roomLeft = canvas.left - scroller.left - 16;
      const right = roomRight >= 140 || roomRight >= roomLeft;
      const width = Math.min(220, right ? roomRight : roomLeft);
      const cards: Array<{ mark: SavedMark; top: number }> = [];
      for (const { mark, area } of entries) {
        const selected = this.selectedId === mark.id;
        let top = Infinity;
        for (const rect of area.rects) {
          const box = displayBox(rect, page, canvas, origin);
          top = Math.min(top, box.top);
          const shape = layer.createDiv({ cls: "pmn-mark is-" + mark.kind });
          shape.toggleClass("is-selected", selected);
          shape.setCssProps({ "--pmn-color": mark.color, "--pmn-border": mark.border });
          setBox(shape, box);
          if (mark.kind === "rectangle") {
            for (const edge of ["top", "bottom", "left", "right"]) {
              shape.createDiv({ cls: "pmn-edge is-" + edge }).addEventListener("click", () => this.callbacks.edit(mark));
            }
          }
        }
        if (mark.note.trim()) cards.push({ mark, top });
      }

      if (this.showMargin && width >= 140 && cards.length) this.renderMargin(layer, cards, width, right);
    }

    for (const page of existing) {
      this.layers.get(page)?.remove();
      this.layers.delete(page);
    }
    this.paintPreview();
  };

  private renderMargin(layer: HTMLElement, cards: Array<{ mark: SavedMark; top: number }>, width: number, right: boolean): void {
    const rail = layer.createDiv({ cls: "pmn-margin is-" + (right ? "right" : "left") });
    rail.style.width = width + "px";
    let bottom = 0;
    for (const { mark, top } of cards.sort((a, b) => a.top - b.top)) {
      const card = rail.createEl("button", { cls: "pmn-margin-note", attr: { type: "button" } });
      card.style.setProperty("--pmn-color", mark.color);
      card.toggleClass("is-selected", this.selectedId === mark.id);
      card.createSpan({ text: mark.note });
      setTooltip(card, mark.note, { placement: right ? "left" : "right" });
      card.addEventListener("click", () => this.callbacks.edit(mark));
      const y = Math.max(top, bottom);
      card.style.top = y + "px";
      bottom = y + card.offsetHeight + 5;
    }
    // Keep cards on their own page when multiple notes have nearby anchors.
    if (bottom > rail.clientHeight) {
      let next = rail.clientHeight;
      for (const card of Array.from(rail.children).reverse() as HTMLElement[]) {
        const y = Math.min(Number.parseFloat(card.style.top), next - card.offsetHeight);
        card.style.top = Math.max(0, y) + "px";
        card.hidden = y < 0;
        next = y - 5;
      }
    }
  }

  highlight(): boolean {
    if (!this.viewer || !this.filePath) return false;
    const selection = this.window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    const layerOf = (node: Node) => (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(".textLayer");
    const start = layerOf(range.startContainer);
    const end = layerOf(range.endContainer);
    if (!start || !end || !this.root.contains(start) || !this.root.contains(end)) return false;
    const quote = selection.toString().trim();
    if (!quote) return false;

    const from = Number(start.parentElement?.dataset.pageNumber);
    const to = Number(end.parentElement?.dataset.pageNumber);
    const areas: Area[] = [];
    for (let page = from; page <= to; page++) {
      const view = this.viewer.getPageView(page - 1);
      const canvas = view?.div.querySelector(":scope > .canvasWrapper")?.getBoundingClientRect();
      const text = view?.div.querySelector(":scope > .textLayer");
      if (!view || !canvas?.width || !canvas.height || !text) continue;

      const fragment = text.doc.createRange();
      const walker = text.doc.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      const rects: Rect[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!range.intersectsNode(node)) continue;
        fragment.selectNodeContents(node);
        if (node === range.startContainer) fragment.setStart(node, range.startOffset);
        if (node === range.endContainer) fragment.setEnd(node, range.endOffset);
        for (const box of fragment.getClientRects()) {
          const rect = onPage(box, canvas, view.viewport);
          if (rect) rects.push(rect);
        }
      }
      if (rects.length) areas.push({ page, rects });
    }
    if (!areas.length) return false;
    selection.removeAllRanges();
    this.callbacks.activate();
    this.callbacks.create({ pdf: this.filePath, kind: "highlight", areas, color: "#ffd54f", border: "solid", quote, note: "" });
    return true;
  }

  toggleRectangle(): void {
    this.setDrawing(!this.drawing);
  }

  private setDrawing(drawing: boolean): void {
    this.cancelDrawing();
    this.drawing = drawing;
    this.root.toggleClass("pmn-drawing", drawing);
    this.rectangleButton?.setAttribute("aria-pressed", String(drawing));
  }

  private pointerDown = (event: PointerEvent): void => {
    if (!this.drawing || !this.viewer || !this.filePath || this.drag || event.button !== 0 || !event.isPrimary) return;
    const element = event.target as Element | null;
    const page = element?.closest<HTMLElement>(".page[data-page-number]");
    const number = Number(page?.dataset.pageNumber);
    if (!page || !page.querySelector(":scope > .canvasWrapper")) return;
    event.preventDefault();
    event.stopPropagation();
    this.root.setPointerCapture(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    const preview = page.createDiv("pmn-layer pmn-preview");
    this.drag = { page: number, id: event.pointerId, start: point, end: point, preview };
  };

  private pointerMove = (event: PointerEvent): void => {
    if (this.drag?.id !== event.pointerId) return;
    this.drag.end = { x: event.clientX, y: event.clientY };
    this.schedulePreview();
  };

  private previewFrame = 0;
  private schedulePreview(): void {
    if (this.previewFrame) return;
    this.previewFrame = this.window.requestAnimationFrame(() => {
      this.previewFrame = 0;
      this.paintPreview();
    });
  }

  private paintPreview(): void {
    if (!this.drag || !this.viewer) return;
    const page = this.viewer.getPageView(this.drag.page - 1);
    const canvas = page?.div.querySelector(":scope > .canvasWrapper")?.getBoundingClientRect();
    if (!page || !canvas?.width || !canvas.height) return;
    const origin = this.drag.preview.parentElement?.getBoundingClientRect();
    if (!origin) return;
    const rect = onPage(this.dragBox(this.drag.end), canvas, page.viewport);
    if (rect) {
      const offset = new DOMRect(origin.left + page.div.clientLeft, origin.top + page.div.clientTop);
      setBox(this.drag.preview, displayBox(rect, page, canvas, offset));
    }
  }

  private dragBox(end: Point): Box {
    const start = this.drag!.start;
    return {
      left: Math.min(start.x, end.x),
      top: Math.min(start.y, end.y),
      right: Math.max(start.x, end.x),
      bottom: Math.max(start.y, end.y),
    };
  }

  private pointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId || !this.viewer) return;
    event.preventDefault();
    event.stopPropagation();
    const box = this.dragBox({ x: event.clientX, y: event.clientY });
    const page = this.viewer.getPageView(drag.page - 1);
    const canvas = page?.div.querySelector(":scope > .canvasWrapper")?.getBoundingClientRect();
    const rect = page && canvas?.width && canvas.height ? onPage(box, canvas, page.viewport) : undefined;
    this.cancelDrawing();
    if (!rect || box.right - box.left < 5 || box.bottom - box.top < 5) return;
    this.setDrawing(false);
    this.callbacks.activate();
    this.callbacks.create({
      pdf: this.filePath, kind: "rectangle", areas: [{ page: drag.page, rects: [rect] }],
      color: "#086ddd", border: "solid", quote: "", note: "",
    });
  };

  private cancelDrawing = (): void => {
    if (!this.drag) return;
    const { id, preview } = this.drag;
    this.drag = undefined;
    preview.remove();
    if (this.root.hasPointerCapture(id)) this.root.releasePointerCapture(id);
    this.window.cancelAnimationFrame(this.previewFrame);
    this.previewFrame = 0;
  };

  jump(mark: SavedMark): void {
    const { page, rects } = mark.areas[0];
    const [left, , , top] = rects[0];
    this.viewer?.scrollPageIntoView({ pageNumber: page, destArray: [null, { name: "XYZ" }, left, top + 28, null] });
  }

  close(): void {
    this.mutation.disconnect();
    this.resize.disconnect();
    this.bindViewer();
    this.window.cancelAnimationFrame(this.frame);
    this.listeners.abort();
    this.setDrawing(false);
    this.toolbar?.remove();
    for (const layer of this.layers.values()) layer.remove();
    this.layers.clear();
  }
}
