import { tr } from "./locale";
import { FileView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { annotatedPdf, downloadPdf } from "./export";
import { isNotePath, Mark, Notes, SavedMark } from "./notes";
import { Editor, Sidebar, sidebarType } from "./ui";
import { Reader } from "./viewer";

export default class PdfMarginNotes extends Plugin {
  private notes!: Notes;
  private readers = new Map<WorkspaceLeaf, Reader>();
  private currentLeaf?: WorkspaceLeaf;
  private selected?: string;
  private showMargin = true;
  private refreshFrame = 0;

  async onload(): Promise<void> {
    this.showMargin = (await this.loadData())?.showMargin !== false;
    this.notes = new Notes(this.app, this.scheduleRefresh);
    this.registerView(sidebarType, (leaf) => new Sidebar(leaf, this.scheduleRefresh));
    const { vault, workspace } = this.app;

    this.registerEvent(vault.on("create", (file) => {
      if (file instanceof TFile && isNotePath(file.path)) void this.notes.read(file).catch(this.report);
    }));
    this.registerEvent(vault.on("modify", (file) => {
      if (file instanceof TFile && isNotePath(file.path)) void this.notes.read(file).catch(this.report);
    }));
    this.registerEvent(vault.on("delete", (file) => {
      if (file instanceof TFile) this.notes.remove(file);
    }));
    this.registerEvent(vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile && (isNotePath(oldPath) || isNotePath(file.path))) {
        void this.notes.read(file).catch(this.report);
      }
      this.scheduleRefresh();
    }));
    this.registerEvent(workspace.on("layout-change", this.scheduleRefresh));
    this.registerEvent(workspace.on("file-open", this.scheduleRefresh));
    this.registerEvent(workspace.on("active-leaf-change", (leaf) => {
      if (leaf?.view.getViewType() === "pdf") this.currentLeaf = leaf;
      this.scheduleRefresh();
    }));
    workspace.onLayoutReady(() => {
      if (workspace.activeLeaf?.view.getViewType() === "pdf") this.currentLeaf = workspace.activeLeaf;
      this.scheduleRefresh();
      void this.notes.load().catch(this.report);
    });

    this.addCommand({ id: "open-sidebar", name: tr("Open PDF notes", "打开 PDF 笔记"), callback: () => void this.openSidebar().catch(this.report) });
    this.addCommand({
      id: "highlight-selection", name: tr("Highlight selected PDF text", "高亮所选 PDF 文字"),
      checkCallback: (checking) => {
        const reader = this.activeReader();
        if (!reader) return false;
        if (!checking && !reader.highlight()) new Notice(tr("Select text in the PDF first.", "请先在 PDF 中选中文字。"));
        return true;
      },
    });
    this.addCommand({
      id: "draw-rectangle", name: tr("Draw a PDF rectangle", "绘制 PDF 矩形"),
      checkCallback: (checking) => {
        const reader = this.activeReader();
        if (!reader) return false;
        if (!checking) reader.toggleRectangle();
        return true;
      },
    });
    this.addCommand({
      id: "export-pdf", name: tr("Export annotated PDF", "导出带标注的 PDF"),
      checkCallback: (checking) => {
        if (!this.fileOf(this.currentLeaf)) return false;
        if (!checking) void this.export().catch(this.report);
        return true;
      },
    });
  }

  onunload(): void {
    window.cancelAnimationFrame(this.refreshFrame);
    for (const reader of this.readers.values()) reader.close();
    this.readers.clear();
  }

  private report = (error: unknown): void => {
    new Notice(error instanceof Error ? error.message : String(error));
  };

  private fileOf(leaf?: WorkspaceLeaf): TFile | null {
    const view = leaf?.view;
    return view instanceof FileView && view.getViewType() === "pdf" ? view.file : null;
  }

  private activeReader(): Reader | undefined {
    const leaf = this.app.workspace.activeLeaf;
    return leaf ? this.readers.get(leaf) : undefined;
  }

  private scheduleRefresh = (): void => {
    if (!this.refreshFrame) this.refreshFrame = window.requestAnimationFrame(this.refresh);
  };

  private refresh = (): void => {
    this.refreshFrame = 0;
    const { workspace } = this.app;
    const leaves = new Set(workspace.getLeavesOfType("pdf").filter((leaf) => this.fileOf(leaf)));
    for (const [leaf, reader] of this.readers) {
      if (leaves.has(leaf)) continue;
      reader.close();
      this.readers.delete(leaf);
    }
    for (const leaf of leaves) {
      const file = this.fileOf(leaf)!;
      let reader = this.readers.get(leaf);
      if (!reader) {
        reader = new Reader(leaf, {
          create: (mark) => this.edit(mark),
          edit: (mark) => {
            this.currentLeaf = leaf;
            this.select(mark);
            this.edit(mark, mark);
          },
          activate: () => { this.currentLeaf = leaf; },
          sidebar: () => {
            this.currentLeaf = leaf;
            void this.openSidebar().catch(this.report);
          },
        });
        this.readers.set(leaf, reader);
      }
      reader.setData(file.path, this.notes.forPdf(file.path), this.selected, this.showMargin);
    }
    if (!this.currentLeaf || !leaves.has(this.currentLeaf)) {
      this.currentLeaf = leaves.values().next().value;
    }
    const file = this.fileOf(this.currentLeaf);
    const marks = file ? this.notes.forPdf(file.path) : [];
    for (const leaf of workspace.getLeavesOfType(sidebarType)) {
      if (!(leaf.view instanceof Sidebar)) continue;
      leaf.view.render({
        title: file?.basename ?? "",
        marks,
        selected: this.selected,
        showMargin: this.showMargin,
        toggleMargin: () => {
          this.showMargin = !this.showMargin;
          this.scheduleRefresh();
          void this.saveData({ showMargin: this.showMargin }).catch(this.report);
        },
        jump: (mark) => {
          if (this.currentLeaf) workspace.setActiveLeaf(this.currentLeaf, { focus: true });
          this.select(mark);
          if (this.currentLeaf) this.readers.get(this.currentLeaf)?.jump(mark);
        },
        edit: (mark) => {
          this.select(mark);
          this.edit(mark, mark);
        },
        export: () => void this.export().catch(this.report),
      });
    }
  };

  private select(mark: SavedMark): void {
    this.selected = mark.id;
    this.scheduleRefresh();
  }

  private edit(mark: Mark, existing?: SavedMark): void {
    new Editor(this.app, mark, async (updated) => {
      this.selected = await this.notes.save(updated, existing);
      this.scheduleRefresh();
    }, existing ? () => this.notes.delete(existing) : undefined).open();
  }

  private async openSidebar(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(sidebarType)[0];
    if (!leaf) {
      const rightLeaf = workspace.getRightLeaf(false);
      if (!rightLeaf) return;
      await rightLeaf.setViewState({ type: sidebarType, active: true });
      leaf = rightLeaf;
    }
    await workspace.revealLeaf(leaf);
    this.scheduleRefresh();
  }

  private async export(): Promise<void> {
    const file = this.fileOf(this.currentLeaf);
    if (!file) return;
    const marks = this.notes.forPdf(file.path);
    if (!marks.length) {
      new Notice(tr("This PDF has no annotations to export.", "此 PDF 没有可导出的标注。"));
      return;
    }
    const doc = this.currentLeaf?.view.containerEl.doc ?? document;
    const bytes = await annotatedPdf(await this.app.vault.readBinary(file), marks);
    downloadPdf(doc, file.basename + ".annotated.pdf", bytes);
  }
}
