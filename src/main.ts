import { tr } from "./locale";
import { FileView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { Backlink, Backlinks, referencedNotes, sourcesForMark } from "./citations";
import { annotatedPdf, downloadPdf } from "./export";
import { Mark, Notes, SavedMark } from "./notes";
import { installPdfLinkRouting, openPdfLinkInLeaf } from "./pdf-links";
import { installRectanglePreviews } from "./rectangle-preview";
import { annotationFolderPath, AnnotationSettings, defaultAnnotationFolder, MarginLayout, Preferences, readMarkStyles } from "./settings";
import { chooseExternalNotes, Editor, Sidebar, sidebarType } from "./ui";
import { Reader } from "./viewer";

export default class PdfMarginNotes extends Plugin {
  private notes!: Notes;
  private backlinks!: Backlinks;
  private readers = new Map<WorkspaceLeaf, Reader>();
  private currentLeaf?: WorkspaceLeaf;
  private selected?: string;
  private editor?: Editor;
  private preferences: Preferences = { annotationFolder: defaultAnnotationFolder, showMargin: true, marginLayout: "both", showExternalNotes: false };
  private settingsWrite = Promise.resolve();
  private refreshFrame = 0;

  async onload(): Promise<void> {
    const previous = await this.loadData();
    this.preferences = {
      annotationFolder: annotationFolderPath(previous?.annotationFolder) ?? defaultAnnotationFolder,
      showMargin: previous?.showMargin !== false,
      marginLayout: previous?.marginLayout === "left" || previous?.marginLayout === "right" ? previous.marginLayout : "both",
      showExternalNotes: previous?.showExternalNotes === true,
      fitMarginWidth: typeof previous?.fitMarginWidth === "number" && Number.isFinite(previous.fitMarginWidth)
        ? Math.max(144, Math.min(480, previous.fitMarginWidth)) : undefined,
      markStyles: readMarkStyles(previous?.markStyles),
    };
    this.notes = new Notes(this.app, this.preferences.annotationFolder, this.scheduleRefresh);
    this.addSettingTab(new AnnotationSettings(this.app, this,
      () => this.preferences.annotationFolder,
      (folder) => this.notes.moveTo(folder, () => this.updatePreferences(() => ({ annotationFolder: folder }))),
      { get: () => this.preferences.marginLayout, set: this.setMarginLayout },
      { get: () => this.preferences.showExternalNotes, set: (showExternalNotes) => this.updatePreferences(() => ({ showExternalNotes })) },
    ));
    this.backlinks = new Backlinks(this.app, this.scheduleRefresh);
    this.registerView(sidebarType, (leaf) => new Sidebar(leaf, this.scheduleRefresh));
    const { vault, workspace } = this.app;
    this.register(installPdfLinkRouting(this.app));
    installRectanglePreviews(this, this.notes);

    this.registerEvent(vault.on("create", (file) => {
      if (file instanceof TFile && this.notes.managesPath(file.path)) void this.notes.read(file).catch(this.report);
    }));
    this.registerEvent(vault.on("modify", (file) => {
      if (file instanceof TFile && this.notes.managesPath(file.path)) void this.notes.read(file).catch(this.report);
    }));
    this.registerEvent(vault.on("delete", (file) => {
      if (!(file instanceof TFile)) return;
      this.notes.remove(file);
      this.backlinks.remove(file);
      this.scheduleRefresh();
    }));
    this.registerEvent(vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile && (this.notes.managesPath(oldPath) || this.notes.managesPath(file.path))) {
        void this.notes.read(file).catch(this.report);
      }
      this.scheduleRefresh();
    }));
    const metadata = this.app.metadataCache;
    this.registerEvent(metadata.on("changed", (file, data, cache) => {
      if (this.backlinks.update(file, cache, data)) this.scheduleRefresh();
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
      for (const file of vault.getMarkdownFiles()) this.backlinks.update(file, metadata.getFileCache(file));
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
    this.editor?.close();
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
        reader = new Reader(leaf, this.app, {
          create: (mark, quick) => {
            if (quick) void this.save(mark).catch(this.report);
            else this.edit(mark);
          },
          openBacklink: (reference) => void this.openBacklink(reference).catch(this.report),
          edit: (mark) => {
            this.currentLeaf = leaf;
            this.select(mark);
            this.edit(mark, mark);
          },
          activate: () => { this.currentLeaf = leaf; },
          toggleMargin: () => void this.updatePreferences(({ showMargin }) => ({ showMargin: !showMargin })).catch(this.report),
          setMarginLayout: (layout) => void this.setMarginLayout(layout).catch(this.report),
          setFitMarginWidth: (fitMarginWidth) => void this.updatePreferences(() => ({ fitMarginWidth })).catch(this.report),
          toggleExternalNotes: () => void this.updatePreferences(({ showExternalNotes }) => ({ showExternalNotes: !showExternalNotes })).catch(this.report),
          export: () => {
            this.currentLeaf = leaf;
            void this.export().catch(this.report);
          },
          sidebar: () => {
            this.currentLeaf = leaf;
            void this.openSidebar().catch(this.report);
          },
        });
        this.readers.set(leaf, reader);
      }
      const marks = this.notes.forPdf(file.path);
      reader.setData(file.path, marks, this.backlinks.forPdf(file, marks), this.selected, this.preferences);
    }
    if (!this.currentLeaf || !leaves.has(this.currentLeaf)) {
      this.currentLeaf = leaves.values().next().value;
    }
    const file = this.fileOf(this.currentLeaf);
    const marks = file ? this.notes.forPdf(file.path) : [];
    const backlinks = file ? this.backlinks.forPdf(file, marks) : [];
    const citations = this.preferences.showExternalNotes ? referencedNotes(backlinks) : [];
    const displayed = [...marks, ...citations].sort((a, b) => a.areas[0].page - b.areas[0].page);
    for (const leaf of workspace.getLeavesOfType(sidebarType)) {
      if (!(leaf.view instanceof Sidebar)) continue;
      leaf.view.render({
        title: file?.basename ?? "",
        marks: displayed,
        selected: this.selected,
        sources: (mark) => sourcesForMark(mark, backlinks),
        openReference: (reference) => void this.openBacklink(reference).catch(this.report),
        openSource: (note) => void this.openBacklink({ file: note.file, line: note.sourceLine }).catch(this.report),
        jump: (mark) => {
          if (this.currentLeaf) workspace.setActiveLeaf(this.currentLeaf, { focus: true });
          this.select(mark);
          if (!this.currentLeaf) return;
          const area = mark.areas[0];
          if ("sourceLine" in mark && area.selection) {
            const link = mark.pdf + "#page=" + area.page + "&selection=" + area.selection.join(",");
            void openPdfLinkInLeaf(this.currentLeaf, link, mark.file.path).catch(this.report);
          } else {
            this.readers.get(this.currentLeaf)?.jump(mark);
          }
        },
        edit: (mark) => {
          this.select(mark);
          this.edit(mark, mark);
        },
      });
    }
  };

  private setMarginLayout = (marginLayout: MarginLayout): Promise<void> => {
    return this.updatePreferences(() => ({ marginLayout }));
  };

  private updatePreferences(change: (current: Preferences) => Partial<Preferences>): Promise<void> {
    const next = this.settingsWrite.catch(() => {}).then(async () => {
      const preferences = { ...this.preferences, ...change(this.preferences) };
      await this.saveData(preferences);
      this.preferences = preferences;
      this.scheduleRefresh();
    });
    this.settingsWrite = next;
    return next;
  }

  private select(mark: { id: string }): void {
    this.selected = mark.id;
    this.scheduleRefresh();
  }

  private edit(mark: Mark, existing?: SavedMark): void {
    this.editor?.close();
    const doc = this.currentLeaf?.view.containerEl.doc ?? document;
    this.editor = new Editor(doc, mark, (updated) => this.save(updated, existing),
      existing ? () => this.notes.delete(existing) : undefined, this.preferences.markStyles);
    this.editor.open();
  }

  private async save(mark: Mark, existing?: SavedMark): Promise<void> {
    this.selected = await this.notes.save(mark, existing);
    this.scheduleRefresh();
    const { kind, color, border, borderWidth } = mark;
    if (!existing || kind !== existing.kind || color !== existing.color
      || border !== existing.border || borderWidth !== existing.borderWidth) {
      void this.updatePreferences(({ markStyles }) => ({
        markStyles: { ...markStyles, [kind]: { color, border, borderWidth } },
      })).catch(this.report);
    }
  }

  private async openBacklink({ file, line }: Pick<Backlink, "file" | "line">): Promise<void> {
    const workspace = this.app.workspace;
    const leaf = workspace.getLeavesOfType("markdown").find((item) =>
      item.view instanceof FileView && item.view.file === file,
    ) ?? workspace.getLeaf("tab");
    await leaf.openFile(file, { active: true, eState: { line, scroll: line, focus: true } });
    await workspace.revealLeaf(leaf);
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
    const leaf = this.currentLeaf;
    const file = this.fileOf(leaf);
    if (!file || !leaf) return;
    const local = this.notes.forPdf(file.path);
    const citations = this.preferences.showExternalNotes ? referencedNotes(this.backlinks.forPdf(file, local)) : [];
    let marks: Mark[] = local;
    if (citations.length) {
      const include = await chooseExternalNotes(this.app, citations.length, local.length > 0);
      if (include === undefined) return;
      if (include) {
        if (this.fileOf(leaf) !== file) throw new Error(tr("The PDF reader has changed.", "当前 PDF 已切换。"));
        const resolved = await this.readers.get(leaf)?.resolveExternalNotes(citations);
        if (!resolved) throw new Error(tr("The PDF reader has closed.", "PDF 阅读器已关闭。"));
        marks = [...marks, ...resolved.marks];
        if (resolved.skipped) new Notice(tr(
          resolved.skipped + " citation locations could not be resolved.",
          "有 " + resolved.skipped + " 处引用无法定位。",
        ));
      }
    }
    if (!marks.length) {
      new Notice(tr("This PDF has no annotations to export.", "此 PDF 没有可导出的标注。"));
      return;
    }
    const bytes = await annotatedPdf(await this.app.vault.readBinary(file), marks);
    downloadPdf(leaf.view.containerEl.doc, file.basename + ".annotated.pdf", bytes);
  }
}
