import { tr } from "./locale";
import { App, Component, ItemView, MarkdownRenderer, Modal, Notice, Setting, WorkspaceLeaf } from "obsidian";
import { blockLink, Mark, SavedMark } from "./notes";
import { iconButton } from "./viewer";

export const sidebarType = "pdf-margin-notes-sidebar";

export class Editor extends Modal {
  constructor(
    app: App,
    private mark: Mark,
    private saveMark: (mark: Mark) => Promise<void>,
    private deleteMark?: () => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, mark } = this;
    this.setTitle(this.deleteMark ? tr("Edit PDF annotation", "编辑 PDF 标注") : mark.kind === "rectangle" ? tr("New PDF rectangle", "新建 PDF 矩形") : tr("New PDF highlight", "新建 PDF 高亮"));
    contentEl.addClass("pmn-editor");
    if (mark.quote) contentEl.createEl("blockquote", { text: mark.quote, cls: "pmn-quote" });
    const controls = contentEl.createDiv("pmn-editor-controls");
    const colorLabel = controls.createEl("label", { text: mark.kind === "rectangle" ? tr("Border color", "边框颜色") : tr("Highlight color", "高亮颜色") });
    const color = colorLabel.createEl("input", { attr: { type: "color", value: mark.color } });
    let border: HTMLSelectElement | undefined;
    if (mark.kind === "rectangle") {
      const label = controls.createEl("label", { text: tr("Border", "边框样式") });
      border = label.createEl("select", { cls: "dropdown" });
      border.createEl("option", { text: tr("Solid", "实线"), value: "solid" });
      border.createEl("option", { text: tr("Dashed", "虚线"), value: "dashed" });
      border.value = mark.border;
    }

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
        new ConfirmDelete(this.app, () => commit(remove)).open();
      }));
    }
    buttons.addButton((button) => button.setButtonText(tr("Cancel", "取消")).onClick(() => this.close()));
    buttons.addButton((button) => button.setButtonText(tr("Save", "保存")).setCta().onClick(() => commit(() =>
      this.saveMark({ ...mark, note: note.value, color: color.value, border: border?.value === "dashed" ? "dashed" : "solid" }),
    )));
    note.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class ConfirmDelete extends Modal {
  constructor(app: App, private remove: () => Promise<void>) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(tr("Delete annotation?", "删除这条标注？"));
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText(tr("Cancel", "取消")).onClick(() => this.close()))
      .addButton((button) => button.setButtonText(tr("Delete", "删除")).setWarning().onClick(async () => {
        this.close();
        await this.remove();
      }));
  }
}

export class Sidebar extends ItemView {
  private rendering?: Component;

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
    this.clear();
  }

  private clear(): void {
    if (this.rendering) this.removeChild(this.rendering);
    this.rendering = undefined;
    this.contentEl.empty();
  }

  render(options: {
    title: string;
    marks: SavedMark[];
    selected?: string;
    showMargin: boolean;
    toggleMargin: () => void;
    jump: (mark: SavedMark) => void;
    edit: (mark: SavedMark) => void;
    export: () => void;
  }): void {
    this.clear();
    const { contentEl } = this;
    contentEl.addClass("pmn-sidebar");
    if (!options.title) {
      contentEl.createEl("p", { cls: "pmn-empty", text: tr("Open a PDF to see its notes.", "打开 PDF 查看对应的笔记。") });
      return;
    }

    const header = contentEl.createDiv("pmn-sidebar-header");
    header.createEl("h3", { text: options.title, attr: { title: options.title } });
    const actions = header.createDiv("pmn-sidebar-actions");
    const margin = iconButton(actions, "panels-right-bottom", tr("Show notes in the page margin", "显示页边笔记"), options.toggleMargin);
    margin.setAttribute("aria-pressed", String(options.showMargin));
    if (options.marks.length) iconButton(actions, "download", tr("Export annotated PDF", "导出带标注的 PDF"), options.export);
    if (!options.marks.length) {
      contentEl.createEl("p", { cls: "pmn-empty", text: tr("Select text or draw a rectangle in the PDF to add an annotation.", "选中文字或绘制矩形来添加标注。") });
      return;
    }

    this.rendering = this.addChild(new Component());
    const list = contentEl.createDiv("pmn-sidebar-list");
    let currentPage = 0;
    for (const mark of options.marks) {
      const page = mark.areas[0].page;
      if (page !== currentPage) list.createEl("h4", { text: tr("Page " + page, "第 " + page + " 页") });
      currentPage = page;

      const card = list.createDiv("pmn-sidebar-note");
      card.style.setProperty("--pmn-color", mark.color);
      card.toggleClass("is-selected", mark.id === options.selected);
      const row = card.createDiv("pmn-sidebar-row");
      const link = row.createEl("button", { cls: "pmn-jump", text: mark.kind === "rectangle" ? tr("Rectangle", "矩形") : tr("Highlight", "文字高亮") });
      link.addEventListener("click", () => options.jump(mark));
      const actions = row.createDiv("pmn-sidebar-actions");
      iconButton(actions, "link", tr("Copy annotation link", "复制批注链接"), () => {
        void row.win.navigator.clipboard.writeText(blockLink(mark)).then(
          () => new Notice(tr("Annotation link copied", "已复制批注链接")),
          () => new Notice(tr("Could not copy the annotation link", "无法复制批注链接")),
        );
      });
      iconButton(actions, "pencil", tr("Edit annotation", "编辑标注"), () => options.edit(mark));
      if (mark.quote) {
        const quote = card.createEl("button", { cls: "pmn-sidebar-quote", text: mark.quote, attr: { title: mark.quote } });
        quote.addEventListener("click", () => options.jump(mark));
      }
      if (mark.note.trim()) {
        const body = card.createDiv("pmn-sidebar-body");
        void MarkdownRenderer.render(this.app, mark.note, body, mark.file.path, this.rendering)
          .catch(() => { body.textContent = mark.note; });
      } else if (!mark.quote) {
        card.createDiv({ cls: "pmn-no-body", text: tr("No note", "无笔记") });
      }
    }
  }
}
