import { tr } from "./locale";
import { App, Component, loadPdfJs, Menu, Notice, WorkspaceLeaf } from "obsidian";
import { Backlink, citationFormats, colors, copyCitation, DisplayNote, ExternalNote, referencedNotes, sourcesForMark, type CitationSource } from "./citations";
import { iconButton } from "./controls";
import { MarginAnchor, renderPageCards } from "./margin-cards";
import { textMarkBounds, textStyles, TextStyle } from "./markup";
import { NotePreview } from "./note-preview";
import { Area, defaultBorderWidth, isTextSelection, Mark, Rect, SavedMark, TextSelection } from "./notes";
import { marginLayoutOptions, type MarginLayout, type MarkStyles, type Preferences } from "./settings";

type Viewport = {
  width: number;
  height: number;
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportRectangle(rect: Rect): number[];
};

type NativeTextLayer = { textDivs: HTMLElement[]; render(): Promise<void> };
type NativeTextLayerConstructor = new (options: { textContentSource: unknown; container: HTMLElement; viewport: Viewport }) => NativeTextLayer;
type ViewerPdf = { numPages: number; getPage(page: number): Promise<{
  getTextContent(): Promise<unknown>;
  getViewport(options: { scale: number }): Viewport & { userUnit?: number };
}> };

type PageView = {
  div: HTMLElement;
  viewport: Viewport;
  pdfPage?: { rotate: number };
  textLayer?: { textLayer?: NativeTextLayer; textDivs?: HTMLElement[]; renderingDone?: boolean };
};
type Viewer = {
  container: HTMLElement;
  currentScale: number;
  currentScaleValue: string;
  currentPageNumber: number;
  pageViewsReady?: boolean;
  pagesPromise?: Promise<unknown>;
  pdfDocument?: ViewerPdf;
  getPageView(index: number): PageView | undefined;
  scrollPageIntoView(options: {
    pageNumber: number;
    destArray?: [null, { name: "XYZ" }, number, number, null];
  }): void;
  eventBus: {
    on(name: string, callback: (event: { pageNumber?: number }) => void): void;
    off(name: string, callback: (event: { pageNumber?: number }) => void): void;
  };
};

// Obsidian exposes the PDF view type but not the PDF.js viewer in its public API.
type ViewerApplication = { pdfViewer?: Viewer; isInitialViewSet?: boolean };

function getViewerApplication(leaf: WorkspaceLeaf): ViewerApplication | undefined {
  const view = leaf.view as { viewer?: { child?: { pdfViewer?: ViewerApplication } } };
  return view.viewer?.child?.pdfViewer;
}

function getViewer(leaf: WorkspaceLeaf): Viewer | undefined {
  const viewer = getViewerApplication(leaf)?.pdfViewer;
  return typeof viewer?.getPageView === "function" && viewer.eventBus ? viewer : undefined;
}

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };
type Drag = { page: number; id: number; start: Point; end: Point; preview: HTMLElement };
type PageHit = { box: Box; mark?: SavedMark; backlink?: Backlink };
type PageEntries = { marks: Array<{ mark: SavedMark; area: Area }>; backlinks: Backlink[] };
type PageOverlay = {
  layer: HTMLElement;
  component: Component;
  hits: PageHit[];
  layout: string;
  viewport: Viewport;
  text: Element | null | undefined;
  textCount?: number;
  unresolvedSelection: boolean;
};
type AnnotationJump = { area: Area; started: boolean; initialViewSettled?: boolean };

function textItem(page: PageView, node: Node, offset: number): [number, number] | undefined {
  const item = node.parentElement?.closest<HTMLElement>(".textLayerNode");
  if (!item) return;
  const divs = page.textLayer?.textLayer?.textDivs ?? page.textLayer?.textDivs;
  const index = item.dataset.idx === undefined ? (divs?.indexOf(item) ?? -1) : Number(item.dataset.idx);
  if (!Number.isSafeInteger(index) || index < 0) return;
  const prefix = item.doc.createRange();
  prefix.selectNodeContents(item);
  prefix.setEnd(node, offset);
  return [index, prefix.toString().length];
}

function pointInItem(element: HTMLElement, offset: number): { node: Node; offset: number } | undefined {
  const walker = element.doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (offset <= length) return { node, offset };
    offset -= length;
  }
}

function backlinkRects(page: PageView, canvas: DOMRect, selection: TextSelection): Rect[] {
  const [startIndex, startOffset, endIndex, endOffset] = selection;
  const layer = page.div.querySelector(".textLayer");
  if (!layer) return [];
  const divs = page.textLayer?.textLayer?.textDivs ?? page.textLayer?.textDivs;
  const item = (index: number) => layer.querySelector<HTMLElement>('.textLayerNode[data-idx="' + index + '"]') ?? divs?.[index];
  const startElement = item(startIndex);
  const endElement = item(endIndex);
  if (!startElement || !endElement || !layer.contains(startElement) || !layer.contains(endElement)) return [];
  const start = pointInItem(startElement, startOffset);
  const end = pointInItem(endElement, endOffset);
  if (!start || !end) return [];
  const range = layer.doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return Array.from(textRects(range, layer, page, canvas), ({ rect }) => rect);
}

// Text fragments omit the container boxes Range#getClientRects can include across lines.
function* textRects(range: Range, layer: Element, page: PageView, canvas: DOMRect) {
  const walker = layer.doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  const fragment = layer.doc.createRange();
  const start = range.startContainer;
  const end = range.endContainer;
  const first = start.nodeType === Node.TEXT_NODE && layer.contains(start) ? start : walker.nextNode();
  if (first) walker.currentNode = first;
  for (let node = first; node; node = walker.nextNode()) {
    if (range.intersectsNode(node)) {
      const from = node === start ? range.startOffset : 0;
      const to = node === end ? range.endOffset : node.textContent?.length ?? 0;
      fragment.setStart(node, from);
      fragment.setEnd(node, to);
      for (const box of fragment.getClientRects()) {
        const rect = onPage(box, canvas, page.viewport);
        if (rect) yield { rect, node, from, to };
      }
    }
    if (node === end) break;
  }
}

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
  private marginButton?: HTMLButtonElement;
  private externalNotesButton?: HTMLButtonElement;
  private showExternalNotes = false;
  private overlays = new Map<HTMLElement, PageOverlay>();
  private selectionRects = new WeakMap<PageView, Map<string, Rect[]>>();
  private contentKey = "";
  private contentVersion = 0;
  private pages = new Map<number, PageEntries>();
  private filePath = "";
  private notesById = new Map<string, DisplayNote>();
  private popup?: HTMLElement;
  private press?: Point;
  private clickStart?: Point;
  private popupPoint?: Point;
  private selectionFrame = 0;
  private notePreview: NotePreview;
  private hoverFrame = 0;
  private hoverEvent?: PointerEvent;
  private selectedId?: string;
  private drawing = false;
  private showMargin = true;
  private marginLayout: MarginLayout = "both";
  private markStyles: MarkStyles = {};
  private fitMarginWidth?: number;
  private previousScale?: string;
  private divider?: HTMLElement;
  private resizingMargin?: { id: number; start: number; width: number; draft: number };
  private horizontalScroll = 0;
  private expandedMargin: { key?: string } = {};
  private expandedMarginSources = new Set<string>();
  private marginPointer?: number;
  private pendingJump?: AnnotationJump;
  private jumpAfterLoad?: AnnotationJump;
  private drag?: Drag;
  private events = ["pagesinit", "documentinit", "pagerendered", "scalechanging", "rotationchanging", "pagechanging"];

  constructor(
    private leaf: WorkspaceLeaf,
    private app: App,
    private callbacks: {
      create: (mark: Mark, quick?: boolean) => void;
      edit: (mark: SavedMark) => void;
      openBacklink: (source: CitationSource) => void;
      sidebar: () => void;
      toggleMargin: () => void;
      setMarginLayout: (layout: MarginLayout) => void;
      setFitMarginWidth: (width?: number) => void;
      toggleExternalNotes: () => void;
      export: () => void;
      activate: () => void;
    },
  ) {
    this.root = leaf.view.containerEl;
    this.window = this.root.win;
    this.notePreview = new NotePreview(this.app, this.root);
    this.mutation = new MutationObserver((records) => {
      if (records.some((record) => !this.isPluginElement(record.target))) this.schedule();
    });
    this.mutation.observe(this.root, { childList: true, subtree: true });
    this.resize = new ResizeObserver(this.schedule);
    this.resize.observe(this.root);

    const options = { capture: true, signal: this.listeners.signal };
    this.root.addEventListener("pointerdown", this.pointerDown, options);
    this.root.addEventListener("pointermove", this.pointerMove, options);
    this.root.addEventListener("wheel", this.cancelJump, { ...options, passive: true });
    this.root.addEventListener("pointerleave", this.notePreview.leave);
    this.root.addEventListener("pointerup", this.pointerUp, options);
    this.root.addEventListener("lostpointercapture", (event) => {
      if (this.drag?.id === event.pointerId) this.cancelDrawing();
    }, options);
    this.root.addEventListener("pointercancel", () => {
      this.press = this.clickStart = undefined;
      this.cancelDrawing();
      this.hideSelection();
    }, options);
    const releaseMarginPointer = (event: PointerEvent) => {
      if (this.marginPointer !== event.pointerId) return;
      this.marginPointer = undefined;
      this.schedule();
    };
    this.root.doc.addEventListener("pointerup", releaseMarginPointer, options);
    this.root.doc.addEventListener("pointercancel", releaseMarginPointer, options);
    this.window.addEventListener("blur", () => {
      if (this.marginPointer === undefined) return;
      this.marginPointer = undefined;
      this.schedule();
    }, options);
    this.root.addEventListener("dragstart", () => {
      this.press = this.clickStart = undefined;
      this.hideSelection();
    }, options);
    this.root.addEventListener("click", this.clickMark, options);
    this.root.addEventListener("scroll", (event) => {
      this.hideSelection();
      this.notePreview.clear();
      const container = this.viewer?.container;
      if (!container || event.target !== container || container.scrollLeft === this.horizontalScroll) return;
      this.horizontalScroll = container.scrollLeft;
      this.schedule();
    }, { ...options, passive: true });
    this.root.doc.addEventListener("pointerdown", (event) => {
      if (this.popup && !this.popup.contains(event.target as Node)) this.hideSelection();
    }, options);
    this.root.doc.addEventListener("pointerup", (event) => {
      if (!this.root.contains(event.target as Node)) this.press = undefined;
    }, options);
    this.root.doc.addEventListener("selectionchange", this.scheduleSelection, { signal: this.listeners.signal });
    this.root.addEventListener("keydown", (event) => {
      if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) this.cancelJump();
      if (event.key !== "Escape") return;
      if (this.drawing) this.setDrawing(false);
      this.hideSelection();
      this.notePreview.clear();
    }, options);
    this.schedule();
  }

  private isPluginElement(node: Node): boolean {
    return node.nodeType === 1 && !!(node as Element).closest(".pmn-layer, .pmn-toolbar");
  }

  isAttached(): boolean {
    return this.root === this.leaf.view.containerEl;
  }

  setData(filePath: string, marks: SavedMark[], backlinks: Backlink[], selectedId: string | undefined,
    { showMargin, marginLayout, showExternalNotes, fitMarginWidth, markStyles }: Preferences,
  ): void {
    if (this.filePath !== filePath) {
      this.expandedMargin.key = undefined;
      this.expandedMarginSources.clear();
      this.cancelJump();
      this.notePreview.clear();
      this.setDrawing(false);
      this.hideSelection();
    }
    this.filePath = filePath;
    this.selectedId = selectedId;
    this.showMargin = showMargin;
    this.marginLayout = marginLayout;
    this.markStyles = markStyles ?? {};
    this.fitMarginWidth = fitMarginWidth;
    this.showExternalNotes = showExternalNotes;
    const externalNotes = referencedNotes(backlinks);
    const content = JSON.stringify([
      filePath, marks, backlinks, externalNotes, selectedId, showMargin, showExternalNotes,
    ], (key, value) => key === "file" ? value.path : key === "external" ? value?.id : value);
    if (content !== this.contentKey) {
      this.contentKey = content;
      this.contentVersion++;
      this.pages.clear();
      this.notesById.clear();
      if (showExternalNotes) {
        for (const note of externalNotes) this.notesById.set(note.id, note);
      }
      const entriesFor = (page: number) => {
        let entries = this.pages.get(page);
        if (!entries) {
          entries = { marks: [], backlinks: [] };
          this.pages.set(page, entries);
        }
        return entries;
      };
      for (const mark of marks) {
        if (!this.notesById.has(mark.id)) this.notesById.set(mark.id, mark);
        for (const area of mark.areas) entriesFor(area.page).marks.push({ mark, area });
      }
      for (const backlink of backlinks) entriesFor(backlink.page).backlinks.push(backlink);
    }
    this.schedule();
  }

  private schedule = (): void => {
    if (!this.frame) this.frame = this.window.requestAnimationFrame(this.render);
  };

  private textLayerRendered = ({ pageNumber }: { pageNumber?: number }): void => {
    const page = pageNumber === undefined ? undefined : this.viewer?.getPageView(pageNumber - 1);
    const overlay = page && this.overlays.get(page.div);
    // PDF.js may show the same spans again without changing their identity or count.
    if (overlay?.unresolvedSelection) overlay.layout = "";
    this.schedule();
  };

  private bindViewer(viewer?: Viewer): void {
    if (this.viewer === viewer) return;
    if (this.viewer) {
      for (const page of this.overlays.keys()) this.removeOverlay(page);
      this.clearMarginFit();
      this.viewer.container.removeAttribute("data-pmn-margin-side");
      this.resize.unobserve(this.viewer.container);
      for (const name of this.events) this.viewer.eventBus.off(name, this.schedule);
      this.viewer.eventBus.off("textlayerrendered", this.textLayerRendered);
    }
    this.viewer = viewer;
    if (viewer) {
      this.horizontalScroll = viewer.container.scrollLeft;
      this.resize.observe(viewer.container);
      for (const name of this.events) viewer.eventBus.on(name, this.schedule);
      viewer.eventBus.on("textlayerrendered", this.textLayerRendered);
    }
  }

  private removeOverlay(page: HTMLElement): void {
    const overlay = this.overlays.get(page);
    if (!overlay) return;
    overlay.component.unload();
    overlay.layer.remove();
    this.overlays.delete(page);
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
    const layoutButton = iconButton(this.toolbar, "columns-2", tr("Page margin layout", "页边笔记布局"), () => {
      const menu = new Menu();
      const labels = marginLayoutOptions();
      for (const layout of ["both", "left", "right"] as const) {
        menu.addItem((item) => item.setTitle(labels[layout]).setChecked(layout === this.marginLayout)
          .onClick(() => this.callbacks.setMarginLayout(layout)));
      }
      if (this.marginLayout !== "both") {
        menu.addSeparator();
        menu.addItem((item) => item.setTitle(tr("Fit PDF beside notes", "缩放 PDF 以容纳笔记"))
          .setChecked(this.fitMarginWidth !== undefined)
          .onClick(() => this.callbacks.setFitMarginWidth(this.fitMarginWidth === undefined ? 250 : undefined)));
      }
      const bounds = layoutButton.getBoundingClientRect();
      menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, layoutButton.doc);
    });
    layoutButton.setAttribute("aria-haspopup", "menu");
    this.marginButton = iconButton(this.toolbar, "panels-right-bottom", tr("Show notes in the page margin", "显示页边笔记"), this.callbacks.toggleMargin);
    this.externalNotesButton = iconButton(this.toolbar, "quote", tr("Show notes from Markdown citations", "显示 Markdown 引用笔记"), this.callbacks.toggleExternalNotes);
    iconButton(this.toolbar, "download", tr("Export annotated PDF", "导出带标注的 PDF"), this.callbacks.export);
    iconButton(this.toolbar, "panel-right", tr("Open PDF notes", "打开 PDF 笔记"), this.callbacks.sidebar);
  }

  private clearMarginFit(): void {
    this.divider?.remove();
    this.divider = undefined;
    this.resizingMargin = undefined;
    const scale = this.previousScale;
    this.previousScale = undefined;
    if (scale && this.viewer?.pdfDocument) this.viewer.currentScaleValue = scale;
  }

  private fitMargin(side?: "left" | "right"): number | undefined {
    const viewer = this.viewer!;
    const container = viewer.container;
    const parent = container.parentElement;
    const page = viewer.getPageView(viewer.currentPageNumber - 1);
    const maxWidth = Math.min(480, container.clientWidth - 200);
    const requested = this.resizingMargin?.draft ?? this.fitMarginWidth;
    if (!side || requested === undefined || !parent || !page || maxWidth < 144
      || page.div.closest(".pdfPresentationMode, .scrollHorizontal, .scrollWrapped, .spread")) {
      if (container.clientWidth > 0) this.clearMarginFit();
      return;
    }
    const width = Math.max(144, Math.min(maxWidth, requested));
    const lane = width + 20;
    this.previousScale ??= viewer.currentScaleValue;
    const pageWidth = page.viewport.width;
    const target = container.clientWidth - lane - 12;
    if (pageWidth > 0 && Math.abs(pageWidth - target) > 1) {
      viewer.currentScale = viewer.currentScale * target / pageWidth;
    }

    if (!this.divider) {
      const divider = parent.createDiv({ cls: "pmn-margin-divider", attr: {
        role: "separator", tabindex: "0", "aria-orientation": "vertical",
        "aria-label": tr("Resize page notes", "调整页边笔记宽度"),
      } });
      this.divider = divider;
      divider.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        const current = Number(divider.getAttribute("aria-valuenow"));
        this.resizingMargin = { id: event.pointerId, start: event.clientX, width: current, draft: current };
        divider.setPointerCapture(event.pointerId);
      });
      divider.addEventListener("pointermove", (event) => {
        const drag = this.resizingMargin;
        if (!drag || drag.id !== event.pointerId) return;
        const direction = divider.dataset.side === "left" ? 1 : -1;
        drag.draft = drag.width + direction * (event.clientX - drag.start);
        this.schedule();
      });
      divider.addEventListener("pointerup", (event) => {
        if (this.resizingMargin?.id !== event.pointerId) return;
        const drag = this.resizingMargin;
        const direction = divider.dataset.side === "left" ? 1 : -1;
        const width = drag.width + direction * (event.clientX - drag.start);
        this.callbacks.setFitMarginWidth(Math.max(144, Math.min(Number(divider.getAttribute("aria-valuemax")), Math.round(width))));
        this.resizingMargin = undefined;
        this.schedule();
      });
      divider.addEventListener("lostpointercapture", () => {
        this.resizingMargin = undefined;
        this.schedule();
      });
      divider.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const increase = event.key === (divider.dataset.side === "left" ? "ArrowRight" : "ArrowLeft");
        const next = Number(divider.getAttribute("aria-valuenow")) + (increase ? 16 : -16);
        this.callbacks.setFitMarginWidth(Math.max(144, Math.min(Number(divider.getAttribute("aria-valuemax")), next)));
      });
    }
    this.divider.dataset.side = side;
    this.divider.setAttrs({ "aria-valuemin": "144", "aria-valuemax": String(maxWidth), "aria-valuenow": String(width) });
    this.divider.setCssProps({
      top: container.offsetTop + "px", height: container.clientHeight + "px",
      left: container.offsetLeft + (side === "left" ? lane : container.clientWidth - lane) + "px",
    });
    return width;
  }

  private render = (): void => {
    this.frame = 0;
    // A focus/layout event can arrive between pressing and clicking a card.
    if (this.marginPointer !== undefined) return;
    this.bindViewer(getViewer(this.leaf));
    if (!this.viewer) return;
    const container = this.viewer.container;
    const side = this.showMargin && this.marginLayout !== "both" ? this.marginLayout : undefined;
    if (side) {
      if (container.dataset.pmnMarginSide !== side) container.dataset.pmnMarginSide = side;
    } else {
      container.removeAttribute("data-pmn-margin-side");
    }
    const marginWidth = this.fitMargin(side);
    this.setupToolbar();
    this.marginButton?.setAttribute("aria-pressed", String(this.showMargin));
    this.externalNotesButton?.setAttribute("aria-pressed", String(this.showExternalNotes));
    const existing = new Set(this.overlays.keys());
    const scrollerLeft = container.getBoundingClientRect().left + container.clientLeft;
    const scrollerRight = scrollerLeft + container.clientWidth;
    for (const [number, entries] of this.pages) {
      const page = this.viewer.getPageView(number - 1);
      const canvas = page?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
      if (!page || !canvas?.width || !canvas.height) continue;
      existing.delete(page.div);
      const previous = this.overlays.get(page.div);
      const layer = previous?.layer.isConnected ? previous.layer : page.div.createDiv("pmn-layer");
      const origin = layer.getBoundingClientRect();
      const room = { left: origin.left - scrollerLeft, right: scrollerRight - origin.right };
      const textLayer = entries.backlinks.length ? page.div.querySelector(".textLayer") : null;
      const text = textLayer?.firstElementChild;
      const textCount = textLayer?.childElementCount;
      const layout = [
        this.contentVersion, canvas.width, canvas.height, canvas.left - origin.left, canvas.top - origin.top,
        origin.width, origin.height, page.pdfPage?.rotate, side, marginWidth,
        this.showMargin ? room.left : 0, this.showMargin ? room.right : 0,
      ].join(",");
      if (previous?.layer === layer && previous.layout === layout && previous.viewport === page.viewport
        && previous.text === text && previous.textCount === textCount) continue;
      previous?.component.unload();
      layer.empty();
      const component = new Component();
      component.load();
      const cards: MarginAnchor[] = [];
      const hits: PageHit[] = [];
      const overlay: PageOverlay = {
        layer, component, hits, layout, viewport: page.viewport, text, textCount, unresolvedSelection: false,
      };
      this.overlays.set(page.div, overlay);
      const painted = new Set<string>();
      const resolvedCitations = new Map<Backlink, Rect[]>();
      const resolveCitation = (link: Backlink) => {
        const cached = resolvedCitations.get(link);
        if (cached) return cached;
        const rects = link.rects ?? (link.selection ? this.resolveSelectionRects(page, canvas, link.selection) : []);
        if (link.selection && !rects.length) overlay.unresolvedSelection = true;
        resolvedCitations.set(link, rects);
        return rects;
      };
      for (const { mark, area } of entries.marks) {
        const selected = this.selectedId === mark.id;
        let anchor: Box | undefined;
        for (const rect of area.rects) {
          const box = displayBox(rect, page, canvas, origin);
          if (!anchor || box.top < anchor.top) anchor = box;
          const shape = layer.createDiv({ cls: "pmn-mark is-" + mark.kind });
          shape.toggleClass("is-selected", selected);
          shape.setCssProps({ "--pmn-color": mark.color, "--pmn-border": mark.border });
          if (mark.kind === "rectangle") {
            const width = rect[2] - rect[0];
            const height = rect[3] - rect[1];
            const scale = Math.sqrt((box.right - box.left) * (box.bottom - box.top) / (width * height));
            const stroke = Math.min(mark.borderWidth ?? defaultBorderWidth, width / 3, height / 3);
            shape.style.setProperty("--pmn-border-width", stroke * scale + "px");
            if (mark.note.trim()) shape.dataset.pmnNoteId = mark.id;
            setBox(shape, box);
            for (const edge of ["top", "bottom", "left", "right"]) {
              shape.createDiv({ cls: "pmn-edge is-" + edge }).addEventListener("click", () => this.callbacks.edit(mark));
            }
          } else {
            hits.push({ box, mark });
            const bounds = textMarkBounds(rect, mark.kind, page.pdfPage?.rotate ?? 0, mark.borderWidth);
            setBox(shape, displayBox(bounds, page, canvas, origin));
            if (mark.kind === "highlight") painted.add(rect.join(","));
          }
        }
        if (anchor && this.showMargin) {
          const sources = this.sourcesFor(mark, (link) =>
            link.page === number ? resolveCitation(link) : this.citationRects(link));
          if (mark.note.trim() || sources.length) cards.push({ mark, anchor, sources });
        }
      }

      const cardIds = new Set<string>();
      for (const backlink of entries.backlinks) {
        const rects = resolveCitation(backlink);
        for (const rect of rects) {
          const box = displayBox(rect, page, canvas, origin);
          hits.push({ box, backlink });
          const external = backlink.external;
          if (this.showExternalNotes && external && !cardIds.has(external.id)) {
            cards.push({ mark: external, anchor: box });
            cardIds.add(external.id);
          }
          const key = rect.join(",");
          if (painted.has(key)) continue;
          const shape = layer.createDiv({ cls: "pmn-mark is-backlink" });
          shape.style.setProperty("--pmn-color", backlink.color);
          setBox(shape, box);
          painted.add(key);
        }
      }
      if (this.showMargin && cards.length) {
        renderPageCards(layer, cards, {
          app: this.app, component, page: number,
          side, maxWidth: marginWidth, room,
          selectedId: this.selectedId, expanded: this.expandedMargin,
          expandedSources: this.expandedMarginSources, openReference: this.callbacks.openBacklink,
          edit: this.callbacks.edit, openList: this.callbacks.sidebar,
        });
      }
    }

    for (const page of existing) this.removeOverlay(page);
    this.paintPreview();
    this.applyJump();
  };

  private readSelection(): { mark: Mark; bounds: DOMRect } | undefined {
    if (!this.viewer || !this.filePath || this.drawing) return;
    const selection = this.window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const layerOf = (node: Node) => (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(".textLayer");
    const start = layerOf(range.startContainer);
    const end = layerOf(range.endContainer);
    if (!start || !end || !this.root.contains(start) || !this.root.contains(end)) return;
    const quote = selection.toString().trim();
    if (!quote) return;

    const from = Number(start.closest<HTMLElement>(".page[data-page-number]")?.dataset.pageNumber);
    const to = Number(end.closest<HTMLElement>(".page[data-page-number]")?.dataset.pageNumber);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from
      || (this.viewer.pdfDocument && to > this.viewer.pdfDocument.numPages)) return;
    const areas: Area[] = [];
    for (let page = from; page <= to; page++) {
      const view = this.viewer.getPageView(page - 1);
      const canvas = view?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
      const text = view?.div.querySelector(".textLayer");
      if (!view || !canvas?.width || !canvas.height || !text) continue;

      const fragments = [...textRects(range, text, view, canvas)];
      if (!fragments.length) continue;
      const first = fragments[0];
      const last = fragments[fragments.length - 1];
      const begin = textItem(view, first.node, first.from);
      const end = textItem(view, last.node, last.to);
      const indices = begin && end ? [...begin, ...end] : undefined;
      areas.push({
        page, rects: fragments.map(({ rect }) => rect),
        selection: isTextSelection(indices) ? indices : undefined,
      });
    }
    if (!areas.length) return;
    return {
      mark: { pdf: this.filePath, kind: "highlight", areas, color: colors[0].hex, border: "solid", quote, note: "" },
      bounds: range.getBoundingClientRect(),
    };
  }

  highlight(): boolean {
    const selection = this.readSelection();
    if (!selection) return false;
    this.finishSelection({ ...selection.mark, ...this.markStyles.highlight });
    return true;
  }

  private finishSelection(mark: Mark, quick = false): void {
    this.hideSelection();
    this.window.getSelection()?.removeAllRanges();
    this.callbacks.activate();
    this.callbacks.create(mark, quick);
  }

  private scheduleSelection = (): void => {
    if (this.press || this.selectionFrame) return;
    this.selectionFrame = this.window.requestAnimationFrame(() => {
      this.selectionFrame = 0;
      if (!this.press) this.showSelection();
    });
  };

  private hideSelection = (): void => {
    this.window.cancelAnimationFrame(this.selectionFrame);
    this.selectionFrame = 0;
    this.popupPoint = undefined;
    this.popup?.remove();
    this.popup = undefined;
  };

  private showSelection(): void {
    const selection = this.readSelection();
    const point = this.popupPoint;
    this.hideSelection();
    if (!selection) return;

    const { mark, bounds } = selection;
    this.notePreview.clear();
    const popup = this.root.doc.body.createDiv({ cls: "pmn-selection", attr: { role: "toolbar", "aria-label": tr("PDF selection", "PDF 选区") } });
    this.popup = popup;
    popup.addEventListener("pointerdown", (event) => event.preventDefault());
    popup.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.hideSelection();
    });
    let style: TextStyle = "highlight";
    const styleGroup = popup.createDiv("pmn-text-style");
    const styleButtons = textStyles.map(({ kind, icon, label }) =>
      iconButton(styleGroup, icon, label(), () => {
        style = kind;
        for (const [index, item] of textStyles.entries()) {
          styleButtons[index].setAttribute("aria-pressed", String(item.kind === style));
        }
      }),
    );
    for (const [index, item] of textStyles.entries()) {
      styleButtons[index].setAttribute("aria-pressed", String(item.kind === style));
    }
    const palette = popup.createDiv("pmn-palette");
    const styledMark = () => ({ ...mark, kind: style, ...this.markStyles[style] });
    const paintPalette = () => {
      palette.empty();
      const remembered = styledMark().color;
      const choices = colors.some(({ hex }) => hex === remembered) ? colors
        : [{ hex: remembered, label: () => tr("Last used color", "上次使用的颜色") }, ...colors];
      for (const color of choices) {
        const swatch = iconButton(palette, "circle", tr("Apply ", "应用颜色 ") + color.label(), () =>
          this.finishSelection({ ...styledMark(), color: color.hex }, true));
        swatch.addClass("pmn-swatch");
        swatch.style.setProperty("--pmn-color", color.hex);
        swatch.setAttribute("aria-pressed", String(color.hex === remembered));
      }
    };
    paintPalette();
    for (const button of styleButtons) button.addEventListener("click", paintPalette);
    iconButton(popup, "pencil", tr("Add annotation", "添加批注"), () => this.finishSelection(styledMark()));
    const citations = popup.createDiv("pmn-citations");
    for (const { format, icon, label } of citationFormats) {
      iconButton(citations, icon, label(), () => copyCitation(citations, styledMark(), format, () => {
        this.window.getSelection()?.removeAllRanges();
        this.hideSelection();
      }));
    }
    const width = popup.offsetWidth;
    const height = popup.offsetHeight;
    const x = point?.x ?? bounds.right;
    const y = point?.y ?? bounds.bottom;
    popup.setCssProps({
      left: Math.max(8, Math.min(x - width / 2, this.window.innerWidth - width - 8)) + "px",
      top: (y + height + 16 <= this.window.innerHeight ? y + 8 : Math.max(8, y - height - 8)) + "px",
    });
  }

  private clickMark = (event: MouseEvent): void => {
    const press = this.clickStart;
    this.clickStart = undefined;
    if (!press || this.drawing || event.button !== 0 || event.defaultPrevented
      || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4
      || this.window.getSelection()?.isCollapsed === false) return;

    const element = event.target as Element | null;
    if (element?.closest("a, button, .annotationLayer, .pmn-edge, .pmn-margin-note")) return;
    const marks = new Set<SavedMark>();
    const links = new Map<string, Backlink>();
    for (const { mark, backlink } of this.hitsAt(element, event.clientX, event.clientY)) {
      if (mark) marks.add(mark);
      if (backlink) links.set(backlink.file.path + ":" + backlink.line, backlink);
    }
    const edits = [...marks];
    const references = [...links.values()];
    if (!edits.length && !references.length) return;

    event.preventDefault();
    event.stopPropagation();
    this.hideSelection();
    if (edits.length && !references.length) {
      this.callbacks.edit(edits[edits.length - 1]);
    } else if (!edits.length && references.length === 1) {
      this.callbacks.openBacklink(references[0]);
    } else {
      const menu = new Menu();
      if (edits.length) {
        menu.addItem((item) => item.setTitle(tr("Edit annotation", "编辑批注")).setIcon("pencil")
          .onClick(() => this.callbacks.edit(edits[edits.length - 1])));
        menu.addSeparator();
      }
      for (const reference of references) {
        menu.addItem((item) => item.setTitle(reference.file.basename + " · " + (reference.line + 1)).setIcon("file-text")
          .onClick(() => this.callbacks.openBacklink(reference)));
      }
      menu.showAtPosition({ x: event.clientX, y: event.clientY }, this.root.doc);
    }
  };

  private hitsAt(element: Element | null, x: number, y: number): PageHit[] {
    const page = element?.closest<HTMLElement>(".page[data-page-number]");
    if (!page) return [];
    const overlay = this.overlays.get(page);
    if (!overlay) return [];
    const origin = overlay.layer.getBoundingClientRect();
    const localX = x - origin.left;
    const localY = y - origin.top;
    return overlay.hits.filter(({ box }) =>
      localX >= box.left && localX <= box.right && localY >= box.top && localY <= box.bottom,
    );
  }

  private trackNoteHover(event: PointerEvent): void {
    if (event.pointerType !== "mouse" || event.buttons || this.drawing) return;
    this.hoverEvent = event;
    if (this.hoverFrame) return;
    this.hoverFrame = this.window.requestAnimationFrame(() => {
      this.hoverFrame = 0;
      const hover = this.hoverEvent;
      this.hoverEvent = undefined;
      if (!hover || this.drawing || this.window.getSelection()?.isCollapsed === false) {
        this.notePreview.leave();
        return;
      }

      const element = hover.target as Element | null;
      const tagged = element?.closest<HTMLElement>("[data-pmn-note-id]");
      const id = tagged?.dataset.pmnNoteId;
      const hits = tagged ? [] : this.hitsAt(element, hover.clientX, hover.clientY);
      const local = hits.find((hit) => hit.mark?.note.trim())?.mark;
      const external = this.showExternalNotes
        ? hits.find((hit) => hit.backlink?.external)?.backlink?.external
        : undefined;
      const mark = id ? this.notesById.get(id) : local ?? external;
      if (mark?.note.trim() && !element?.closest("button, .pmn-reference-list")) {
        const card = tagged?.matches(".pmn-margin-note") ? tagged : undefined;
        this.notePreview.enter(mark, card?.getBoundingClientRect() ?? new DOMRect(hover.clientX, hover.clientY));
      } else {
        this.notePreview.leave();
      }
    });
  }

  toggleRectangle(): void {
    this.setDrawing(!this.drawing);
  }

  private setDrawing(drawing: boolean): void {
    this.cancelDrawing();
    this.drawing = drawing;
    if (drawing) this.hideSelection();
    this.root.toggleClass("pmn-drawing", drawing);
    this.rectangleButton?.setAttribute("aria-pressed", String(drawing));
  }

  private pointerDown = (event: PointerEvent): void => {
    if (!this.viewer || !this.filePath || this.drag || event.button !== 0 || !event.isPrimary) return;
    this.cancelJump();
    this.notePreview.clear();
    const element = event.target as Element | null;
    if (!this.drawing && element?.closest(".pmn-margin-note")) {
      this.press = this.clickStart = undefined;
      this.marginPointer = event.pointerId;
      return;
    }
    const page = element?.closest<HTMLElement>(".page[data-page-number]");
    this.clickStart = undefined;
    if (!this.drawing) {
      this.press = page ? { x: event.clientX, y: event.clientY } : undefined;
      return;
    }
    const number = Number(page?.dataset.pageNumber);
    const canvas = page?.querySelector(".canvasWrapper")?.getBoundingClientRect();
    if (!page || !canvas || event.clientX < canvas.left || event.clientX >= canvas.right
      || event.clientY < canvas.top || event.clientY >= canvas.bottom) return;
    event.preventDefault();
    event.stopPropagation();
    this.root.setPointerCapture(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    const preview = page.createDiv("pmn-layer pmn-preview");
    this.drag = { page: number, id: event.pointerId, start: point, end: point, preview };
  };

  private pointerMove = (event: PointerEvent): void => {
    if (!this.drag) {
      this.trackNoteHover(event);
      return;
    }
    if (this.drag.id !== event.pointerId) return;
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
    const canvas = page?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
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
    if (!drag) {
      if (event.button !== 0 || !event.isPrimary || !this.press) return;
      this.clickStart = this.press;
      this.press = undefined;
      this.popupPoint = { x: event.clientX, y: event.clientY };
      this.scheduleSelection();
      return;
    }
    if (drag.id !== event.pointerId || !this.viewer) return;
    event.preventDefault();
    event.stopPropagation();
    const box = this.dragBox({ x: event.clientX, y: event.clientY });
    const page = this.viewer.getPageView(drag.page - 1);
    const canvas = page?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
    const rect = page && canvas?.width && canvas.height ? onPage(box, canvas, page.viewport) : undefined;
    this.cancelDrawing();
    if (!rect || box.right - box.left < 5 || box.bottom - box.top < 5) return;
    this.setDrawing(false);
    this.callbacks.activate();
    this.callbacks.create({
      pdf: this.filePath, kind: "rectangle", areas: [{ page: drag.page, rects: [rect] }],
      color: "#086ddd", border: "solid", quote: "", note: "",
      ...this.markStyles.rectangle,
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

  jump(mark: DisplayNote): void {
    const area = mark.areas[0];
    if (mark.pdf !== this.filePath || !area) return;
    this.jumpAfterLoad = undefined;
    this.pendingJump = { area, started: false };
    this.schedule();
  }

  private cancelJump = (): void => {
    this.pendingJump = this.jumpAfterLoad = undefined;
  };

  private applyJump(): void {
    const viewer = this.viewer;
    const jump = this.pendingJump;
    if (!jump || !viewer?.pdfDocument || !viewer.container.clientWidth || !viewer.container.clientHeight) return;
    if (getViewerApplication(this.leaf)?.isInitialViewSet === false) return;
    const area = jump.area;
    const page = viewer.getPageView(area.page - 1);
    if (!page) {
      if (area.page > viewer.pdfDocument.numPages) {
        this.pendingJump = undefined;
        new Notice(tr("The annotation page no longer exists.", "该批注所在页已不存在。"));
      }
      return;
    }
    const rect = area.rects[0] ?? (area.selection ? this.citationRects(area)[0] : undefined);
    if (!page.pdfPage || (!rect && area.selection && !page.textLayer?.renderingDone)) {
      if (!jump.started) {
        jump.started = true;
        viewer.scrollPageIntoView({ pageNumber: area.page });
      }
      return;
    }
    this.pendingJump = undefined;
    if (viewer.pageViewsReady === false && viewer.pagesPromise && !jump.initialViewSettled) {
      // PDF.js can apply the saved position again after it knows the page sizes.
      this.jumpAfterLoad = jump;
      void viewer.pagesPromise.then(() => {
        if (this.viewer !== viewer || this.jumpAfterLoad !== jump) return;
        this.jumpAfterLoad = undefined;
        this.pendingJump = { area, started: false, initialViewSettled: true };
        this.schedule();
      }, () => {
        if (this.jumpAfterLoad === jump) this.jumpAfterLoad = undefined;
      });
    }
    if (!rect) {
      if (!jump.started) viewer.scrollPageIntoView({ pageNumber: area.page });
      return;
    }
    const [x1, y1, x2, y2] = page.viewport.convertToViewportRectangle(rect);
    const [x, y] = page.viewport.convertToPdfPoint(Math.min(x1, x2), Math.min(y1, y2) - 24);
    viewer.scrollPageIntoView({ pageNumber: area.page, destArray: [null, { name: "XYZ" }, x, y, null] });
  }

  sourcesFor(mark: SavedMark, resolveRects = (link: Backlink) => this.citationRects(link)): Backlink[] {
    const pages = new Set(mark.areas.map(({ page }) => page));
    const links = Array.from(pages).flatMap((page) => this.pages.get(page)?.backlinks ?? []);
    return sourcesForMark(mark, links, resolveRects);
  }

  private citationRects({ page, selection }: { page: number; selection?: TextSelection }): Rect[] {
    const view = this.viewer?.getPageView(page - 1);
    const canvas = view?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
    return view && canvas?.width && canvas.height && selection ? this.resolveSelectionRects(view, canvas, selection) : [];
  }

  private resolveSelectionRects(page: PageView, canvas: DOMRect, selection: TextSelection): Rect[] {
    const key = selection.join(",");
    const cached = this.selectionRects.get(page);
    const previous = cached?.get(key);
    if (previous) return previous;

    // Store only measured PDF coordinates. A hidden text layer during zoom
    // produces an empty result and must remain eligible for a retry.
    const rects = backlinkRects(page, canvas, selection);
    if (rects.length) {
      const selections = cached ?? new Map<string, Rect[]>();
      selections.set(key, rects);
      if (!cached) this.selectionRects.set(page, selections);
    }
    return rects;
  }

  async resolveExternalNotes(notes: ExternalNote[]): Promise<{ marks: Mark[]; skipped: number }> {
    const viewer = this.viewer;
    const pdf = viewer?.pdfDocument;
    if (!viewer || !pdf) return { marks: [], skipped: notes.flatMap((note) => note.areas).length };
    let textLayerModule: Promise<{ TextLayer: NativeTextLayerConstructor }> | undefined;
    const marks = notes.map((note): Mark => ({ ...note, areas: [] }));
    const byPage = new Map<number, Array<{ area: Area; mark: Mark }>>();
    for (const [index, note] of notes.entries()) {
      for (const area of note.areas) {
        const entries = byPage.get(area.page) ?? [];
        entries.push({ area, mark: marks[index] });
        byPage.set(area.page, entries);
      }
    }
    let skipped = 0;
    for (const [number, entries] of byPage) {
      if (number > pdf.numPages) { skipped += entries.length; continue; }
      const page = viewer.getPageView(number - 1);
      const canvas = page?.div.querySelector(".canvasWrapper")?.getBoundingClientRect();
      const unresolved: typeof entries = [];
      const resolved = new Map<Mark, Rect[]>();
      const add = (mark: Mark, rects: Rect[]) => {
        const existing = resolved.get(mark);
        if (existing) existing.push(...rects);
        else resolved.set(mark, [...rects]);
      };
      for (const entry of entries) {
        const { area, mark } = entry;
        const rects = area.rects.length ? area.rects
          : page && canvas?.width && area.selection ? backlinkRects(page, canvas, area.selection) : [];
        if (rects.length) add(mark, rects);
        else unresolved.push(entry);
      }
      if (unresolved.length) {
        // Measure the text without relying on any visible PDF page having a text layer.
        const host = this.root.doc.body.createDiv("pdfViewer pmn-export-text");
        try {
          textLayerModule ??= loadPdfJs();
          const [{ TextLayer }, pdfPage] = await Promise.all([textLayerModule, pdf.getPage(number)]);
          const viewport = pdfPage.getViewport({ scale: 1 });
          host.setCssProps({ "--scale-factor": "1", "--user-unit": String(viewport.userUnit ?? 1),
            "--scale-round-x": "1px", "--scale-round-y": "1px" });
          const div = host.createDiv("page");
          const container = div.createDiv("textLayer");
          const textLayer = new TextLayer({ textContentSource: await pdfPage.getTextContent(), container, viewport });
          await textLayer.render();
          const measure = container.getBoundingClientRect();
          const proxy = { div, viewport, textLayer: { textLayer } };
          for (const { area, mark } of unresolved) {
            const rects = area.selection ? backlinkRects(proxy, measure, area.selection) : [];
            if (rects.length) add(mark, rects);
            else skipped++;
          }
        } catch {
          skipped += unresolved.length;
        } finally {
          host.remove();
        }
      }
      for (const [mark, rects] of resolved) mark.areas.push({ page: number, rects });
    }
    return { marks: marks.filter((mark) => mark.areas.length), skipped };
  }

  close(): void {
    this.mutation.disconnect();
    this.resize.disconnect();
    this.cancelJump();
    this.bindViewer();
    this.window.cancelAnimationFrame(this.frame);
    this.listeners.abort();
    this.root.removeEventListener("pointerleave", this.notePreview.leave);
    this.window.cancelAnimationFrame(this.hoverFrame);
    this.notePreview.clear();
    this.hideSelection();
    this.setDrawing(false);
    this.toolbar?.remove();
  }
}
