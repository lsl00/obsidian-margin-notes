import { App, Component, MarkdownRenderer } from "obsidian";
import { tr } from "./locale";
import type { DisplayNote } from "./citations";

export class NotePreview {
  private win: Window;
  private mark?: DisplayNote;
  private element?: HTMLElement;
  private component?: Component;
  private showTimer = 0;
  private hideTimer = 0;

  constructor(private app: App, private root: HTMLElement) {
    this.win = root.win;
  }

  enter(mark: DisplayNote, anchor: DOMRect): void {
    this.win.clearTimeout(this.hideTimer);
    this.hideTimer = 0;
    if (this.mark?.id === mark.id && this.mark.note === mark.note) return;

    this.clear();
    this.mark = mark;
    this.showTimer = this.win.setTimeout(() => this.open(mark, anchor), 280);
  }

  leave = (): void => {
    if (!this.element) {
      this.clear();
      return;
    }
    if (!this.hideTimer) this.hideTimer = this.win.setTimeout(() => this.clear(), 160);
  };

  clear(): void {
    this.win.clearTimeout(this.showTimer);
    this.win.clearTimeout(this.hideTimer);
    this.showTimer = this.hideTimer = 0;
    this.mark = undefined;
    this.component?.unload();
    this.component = undefined;
    this.element?.remove();
    this.element = undefined;
  }

  private open(mark: DisplayNote, anchor: DOMRect): void {
    if (!this.root.isConnected) return;
    const element = this.root.doc.body.createDiv({
      cls: "pmn-note-preview markdown-rendered",
      attr: { role: "region", "aria-label": tr("Annotation preview", "批注预览") },
    });
    this.element = element;
    element.addEventListener("pointerenter", () => {
      this.win.clearTimeout(this.hideTimer);
      this.hideTimer = 0;
    });
    element.addEventListener("pointerleave", this.leave);
    element.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.clear();
    });

    const position = () => {
      if (!element.isConnected) return;
      const { offsetWidth: width, offsetHeight: height } = element;
      const preferred = anchor.right + 10 + width <= this.win.innerWidth - 8
        ? anchor.right + 10 : anchor.left - width - 10;
      const maxTop = this.win.innerHeight - height - 8;
      element.setCssProps({
        left: Math.max(8, Math.min(preferred, this.win.innerWidth - width - 8)) + "px",
        top: Math.max(8, Math.min(anchor.top, maxTop)) + "px",
      });
    };

    const component = new Component();
    this.component = component;
    component.load();
    void MarkdownRenderer.render(this.app, mark.note, element, mark.file.path, component)
      .catch(() => { element.textContent = mark.note; })
      .then(position);
    position();
  }
}
