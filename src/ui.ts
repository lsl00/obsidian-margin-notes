import { tr } from "./locale";
import { App, Component, ItemView, MarkdownRenderer, Modal, Notice, Setting, WorkspaceLeaf } from "obsidian";
import { citationMenu, colors, copyText, DisplayNote, rectangleLinkButton, renderReferenceList, sourceNoteButton, type CitationSource } from "./citations";
import { annotationLabel, defaultTextLineWidths, isTextStyle, textStyles } from "./markup";
import { blockLink, defaultBorderWidth, isBorderWidth, Mark, SavedMark } from "./notes";
import { iconButton } from "./controls";
import type { MarkStyles } from "./settings";

export const sidebarType = "pdf-margin-notes-sidebar";

export class Editor {
  private contentEl?: HTMLElement;

  constructor(
    private doc: Document,
    private mark: Mark,
    private saveMark: (mark: Mark) => Promise<void>,
    private deleteMark?: () => Promise<void>,
    private markStyles?: MarkStyles,
  ) {}

  open(): void {
    const title = this.deleteMark ? tr("Edit PDF annotation", "编辑 PDF 标注") : tr("New PDF annotation", "新建 PDF 标注");
    const contentEl = this.doc.body.createDiv({ cls: "pmn-editor", attr: { role: "dialog", "aria-label": title } });
    this.contentEl = contentEl;
    const { mark } = this;
    const header = contentEl.createDiv("pmn-editor-header");
    header.createEl("strong", { text: title });
    const headerActions = header.createDiv("pmn-note-actions");
    if (mark.quote) contentEl.createEl("blockquote", { text: mark.quote, cls: "pmn-quote" });
    const controls = contentEl.createDiv("pmn-editor-controls");
    const colorLabel = controls.createEl("label", { text: mark.kind === "rectangle" ? tr("Border color", "边框颜色") : tr("Annotation color", "标注颜色") });
    const color = colorLabel.createEl("input", { attr: { type: "color", value: mark.color } });
    rectangleLinkButton(headerActions, mark, () => color.value);
    iconButton(headerActions, "x", tr("Close", "关闭"), () => this.close());
    const palette = controls.createDiv("pmn-editor-palette");
    const presets = mark.kind === "rectangle"
      ? [...colors, { hex: "#ff8585", label: () => tr("Red", "红色") }, { hex: "#086ddd", label: () => tr("Deep blue", "深蓝色") }]
      : colors;
    const swatches = presets.map(({ hex, label }) => {
      const button = iconButton(palette, "circle", label(), () => {
        color.value = hex;
        updateSwatches();
      });
      button.addClass("pmn-swatch");
      button.style.setProperty("--pmn-color", hex);
      return { button, hex };
    });
    const updateSwatches = () => {
      for (const { button, hex } of swatches) button.setAttribute("aria-pressed", String(color.value === hex));
    };
    color.addEventListener("input", updateSwatches);
    updateSwatches();
    let border: HTMLSelectElement | undefined;
    let style: HTMLSelectElement | undefined;
    if (mark.kind === "rectangle") {
      const label = controls.createEl("label", { text: tr("Border", "边框样式") });
      border = label.createEl("select", { cls: "dropdown" });
      border.createEl("option", { text: tr("Solid", "实线"), value: "solid" });
      border.createEl("option", { text: tr("Dashed", "虚线"), value: "dashed" });
      border.value = mark.border;
    } else {
      const label = controls.createEl("label", { text: tr("Style", "标注样式") });
      style = label.createEl("select", { cls: "dropdown" });
      for (const item of textStyles) style.createEl("option", { text: item.label(), value: item.kind });
      style.value = mark.kind;
    }
    const widthLabel = controls.createEl("label", { text: tr("Width (pt)", "线宽（pt）") });
    const getKind = () => isTextStyle(style?.value) ? style.value : mark.kind;
    const lineWidths = {
      underline: String(this.markStyles?.underline?.borderWidth ?? defaultTextLineWidths.underline),
      strikeout: String(this.markStyles?.strikeout?.borderWidth ?? defaultTextLineWidths.strikeout),
    };
    if (mark.kind === "underline" || mark.kind === "strikeout") {
      lineWidths[mark.kind] = String(mark.borderWidth ?? defaultTextLineWidths[mark.kind]);
    }
    const width = widthLabel.createEl("input", { attr: {
      type: "number", required: "", min: "0.5", max: "12", step: "0.5",
      value: String(mark.borderWidth ?? defaultBorderWidth),
    } });
    const updateWidth = () => {
      const kind = getKind();
      widthLabel.hidden = kind === "highlight";
      if (kind === "underline" || kind === "strikeout") width.value = lineWidths[kind];
    };
    style?.addEventListener("change", updateWidth);
    width.addEventListener("input", () => {
      const kind = getKind();
      if (kind === "underline" || kind === "strikeout") lineWidths[kind] = width.value;
    });
    updateWidth();

    const bodyLabel = contentEl.createEl("label", { cls: "pmn-editor-note", text: tr("Note (optional)", "笔记（可留空）") });
    const note = bodyLabel.createEl("textarea", { attr: { rows: "5", placeholder: "Markdown" } });
    note.value = mark.note;

    const buttons = new Setting(contentEl).setClass("pmn-editor-buttons");
    let busy = false;
    const commit = async (action: () => Promise<void>) => {
      if (busy) return;
      busy = true;
      try {
        await action();
        this.close();
      } catch (error) {
        new Notice(error instanceof Error ? error.message : String(error));
      } finally {
        busy = false;
      }
    };
    if (this.deleteMark) {
      const remove = this.deleteMark;
      buttons.addButton((button) => button.setButtonText(tr("Delete", "删除")).setWarning().onClick(() => {
        if (confirm.hidden) {
          confirm.hidden = false;
          button.setButtonText(tr("Confirm deletion", "确认删除"));
        } else {
          void commit(remove);
        }
      }));
    }
    const confirm = contentEl.createEl("p", { cls: "pmn-editor-confirm", text: tr("Delete this annotation?", "删除这条批注？") });
    confirm.hidden = true;
    const save = () => {
      if (!widthLabel.hidden && (!width.reportValidity() || !isBorderWidth(width.valueAsNumber))) {
        width.focus();
        return;
      }
      void commit(() => this.saveMark({
        ...mark,
        kind: getKind(),
        note: note.value,
        color: color.value,
        border: border?.value === "dashed" ? "dashed" : "solid",
        borderWidth: widthLabel.hidden ? undefined : width.valueAsNumber,
      }));
    };
    buttons.addButton((button) => button.setButtonText(tr("Cancel", "取消")).onClick(() => this.close()));
    buttons.addButton((button) => button.setButtonText(tr("Save", "保存")).setCta().onClick(save));
    contentEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") this.close();
        else save();
      }
    });
    note.focus({ preventScroll: true });
  }

  close(): void {
    this.contentEl?.remove();
    this.contentEl = undefined;
  }
}

export class Sidebar extends ItemView {
  private rendering?: Component;
  private query = "";
  private expandedSources = new Set<string>();
  private renderedContent?: string;

  constructor(leaf: WorkspaceLeaf, private refresh: () => void) {
    super(leaf);
  }
  getViewType(): string { return sidebarType; }
  getDisplayText(): string { return tr("PDF notes", "PDF 笔记"); }
  getIcon(): string { return "notebook-pen"; }

  async onOpen(): Promise<void> {
    this.refresh();
  }

  async onClose(): Promise<void> {
    this.renderedContent = undefined;
    this.expandedSources.clear();
    this.clear();
  }

  private clear(): void {
    if (this.rendering) this.removeChild(this.rendering);
    this.rendering = undefined;
    this.contentEl.empty();
  }

  render(options: {
    title: string;
    marks: DisplayNote[];
    selected?: string;
    sources: (mark: SavedMark) => CitationSource[];
    openReference: (reference: CitationSource) => void;
    jump: (mark: DisplayNote) => void;
    edit: (mark: SavedMark) => void;
  }): void {
    const { contentEl } = this;
    const rows = options.marks.map((mark) => ({
      mark,
      sources: "sourceLine" in mark ? [] : options.sources(mark),
    }));
    const content = JSON.stringify([options.title, rows.map(({ mark, sources }) => {
      const { file, ...data } = mark;
      return [file.path, data, sources.map(({ file, line, excerpt }) => [file.path, line, excerpt])];
    })]);
    if (this.renderedContent === content) {
      for (const card of contentEl.querySelectorAll<HTMLElement>(".pmn-sidebar-note")) {
        card.toggleClass("is-selected", card.dataset.pmnNoteId === options.selected);
      }
      return;
    }
    this.renderedContent = content;
    const previousSearch = contentEl.querySelector<HTMLInputElement>(".pmn-sidebar-search input");
    const restoreFocus = previousSearch !== null && contentEl.doc.activeElement === previousSearch;
    const cursor = previousSearch?.selectionStart ?? this.query.length;
    const scroll = contentEl.scrollTop;
    this.clear();
    contentEl.addClass("pmn-sidebar");
    if (!options.title) {
      contentEl.createEl("p", { cls: "pmn-empty", text: tr("Open a PDF to see its notes.", "打开 PDF 查看对应的笔记。") });
      return;
    }

    const header = contentEl.createDiv("pmn-sidebar-header");
    const heading = header.createDiv("pmn-sidebar-title");
    heading.createEl("h3", { text: options.title, attr: { title: options.title } });
    heading.createDiv({
      cls: "pmn-sidebar-summary",
      text: options.marks.length + tr(options.marks.length === 1 ? " annotation" : " annotations", " 条批注"),
    });
    if (!options.marks.length) {
      contentEl.createEl("p", { cls: "pmn-empty", text: tr("Select text or draw a rectangle in the PDF to add an annotation.", "选中文字或绘制矩形来添加标注。") });
      return;
    }

    const search = contentEl.createDiv("pmn-sidebar-search search-input-container")
      .createEl("input", { type: "search", attr: { placeholder: tr("Search annotations", "搜索批注"), "aria-label": tr("Search annotations", "搜索批注") } });
    search.value = this.query;
    this.rendering = this.addChild(new Component());
    const list = contentEl.createDiv("pmn-sidebar-list");
    const labels: Array<{ group: HTMLElement; card: HTMLElement; text: string }> = [];
    let currentPage = 0;
    let group: HTMLElement = list;
    let pageTitle = "";
    for (const { mark, sources } of rows) {
      const page = mark.areas[0].page;
      if (page !== currentPage) {
        pageTitle = tr("Page " + page, "第 " + page + " 页");
        group = list.createEl("section", { cls: "pmn-sidebar-page" });
        group.createEl("h4", { text: pageTitle });
        currentPage = page;
      }

      const card = group.createDiv({ cls: "pmn-sidebar-note", attr: { "data-pmn-note-id": mark.id } });
      card.style.setProperty("--pmn-color", mark.color);
      card.toggleClass("is-selected", mark.id === options.selected);
      const row = card.createDiv("pmn-sidebar-row");
      const link = row.createEl("button", { cls: "pmn-jump", text: "sourceLine" in mark ? mark.file.basename : annotationLabel(mark.kind) });
      link.addEventListener("click", () => options.jump(mark));
      card.addEventListener("click", (event) => {
        const target = event.target as Element;
        if (target.closest("a, button, input, iframe, .pmn-reference-list, [contenteditable]")) return;
        const selection = card.win.getSelection();
        if (selection && !selection.isCollapsed && selection.containsNode(card, true)) return;
        options.jump(mark);
      });
      const actions = row.createDiv("pmn-sidebar-actions");
      if ("sourceLine" in mark) {
        sourceNoteButton(actions, mark, options.openReference);
      } else {
        iconButton(actions, "link", tr("Copy annotation block link", "复制批注块链接"), () =>
          copyText(actions, blockLink(mark), tr("Annotation link copied", "已复制批注链接")),
        );
        const cite = iconButton(actions, "quote", tr("Copy PDF citation", "复制 PDF 引用"), () => citationMenu(cite, mark));
        rectangleLinkButton(actions, mark);
        iconButton(actions, "pencil", tr("Edit annotation", "编辑标注"), () => options.edit(mark));
      }
      labels.push({ group, card, text: [pageTitle, link.textContent, mark.note, mark.quote].join(" ").toLocaleLowerCase() });
      if (mark.note.trim()) {
        const body = card.createDiv("pmn-sidebar-body markdown-rendered");
        void MarkdownRenderer.render(this.app, mark.note, body, mark.file.path, this.rendering)
          .catch(() => { body.textContent = mark.note; });
      } else if (!mark.quote) {
        card.createDiv({ cls: "pmn-no-body", text: tr("No note", "无笔记") });
      }
      if (mark.quote) {
        const quote = card.createEl("button", { cls: "pmn-sidebar-quote", text: mark.quote, attr: { title: mark.quote } });
        quote.addEventListener("click", () => options.jump(mark));
      }
      if (sources.length) {
        const details = renderReferenceList(card, sources, options.openReference);
        details.open = this.expandedSources.has(mark.id);
        details.addEventListener("toggle", () => {
          if (!details.isConnected) return;
          if (details.open) this.expandedSources.add(mark.id);
          else this.expandedSources.delete(mark.id);
        });
      }
    }
    const noResults = contentEl.createEl("p", { cls: "pmn-empty", text: tr("No matching annotations.", "没有匹配的批注。") });
    const filter = () => {
      const query = search.value.trim().toLocaleLowerCase();
      const visiblePages = new Set<HTMLElement>();
      for (const { group, card, text } of labels) {
        card.hidden = !text.includes(query);
        if (!card.hidden) visiblePages.add(group);
      }
      for (const section of list.children) (section as HTMLElement).hidden = !visiblePages.has(section as HTMLElement);
      noResults.hidden = visiblePages.size !== 0;
    };
    search.addEventListener("input", () => {
      this.query = search.value;
      filter();
    });
    filter();
    if (restoreFocus) {
      search.focus({ preventScroll: true });
      search.setSelectionRange(cursor, cursor);
    }
    contentEl.scrollTop = scroll;
  }
}

export function chooseExternalNotes(app: App, count: number, hasLocal: boolean): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    class ExportChoice extends Modal {
      private choice?: boolean;
      onOpen(): void {
        this.setTitle(tr("Export annotated PDF", "导出带标注的 PDF"));
        this.contentEl.createEl("p", { text: tr(
          "Include " + count + " external Markdown notes?",
          "是否包含 " + count + " 条外部 Markdown 引用笔记？",
        ) });
        const actions = new Setting(this.contentEl);
        actions.addButton((button) => button.setButtonText(tr("Cancel", "取消")).onClick(() => this.close()));
        if (hasLocal) actions.addButton((button) => button.setButtonText(tr("Only plugin annotations", "仅本插件批注")).onClick(() => {
          this.choice = false;
          this.close();
        }));
        actions.addButton((button) => button.setButtonText(tr("Include external notes", "包含外部笔记")).setCta().onClick(() => {
          this.choice = true;
          this.close();
        }));
      }
      onClose(): void { resolve(this.choice); }
    }
    new ExportChoice(app).open();
  });
}
