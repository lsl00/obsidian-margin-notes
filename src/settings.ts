import { App, normalizePath, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { tr } from "./locale";
import { isBorderWidth, type Mark } from "./notes";
import { textStyles } from "./markup";

export const defaultAnnotationFolder = "PDF Annotations";

export type MarginLayout = "both" | "left" | "right";
export type MarkStyles = Partial<Record<Mark["kind"], Pick<Mark, "color" | "border" | "borderWidth">>>;

export function readMarkStyles(value: unknown): MarkStyles {
  const styles: MarkStyles = {};
  if (!value || typeof value !== "object") return styles;
  for (const kind of ["rectangle", ...textStyles.map(({ kind }) => kind)] as const) {
    const style = (value as Record<string, unknown>)[kind];
    if (!style || typeof style !== "object" || !("color" in style)
      || typeof style.color !== "string" || !/^#[\da-f]{6}$/i.test(style.color)) continue;
    styles[kind] = {
      color: style.color,
      border: kind === "rectangle" && "border" in style && style.border === "dashed" ? "dashed" : "solid",
      borderWidth: (kind === "rectangle" || kind === "strikeout") && "borderWidth" in style
        && isBorderWidth(style.borderWidth) ? style.borderWidth : undefined,
    };
  }
  return styles;
}

export function marginLayoutOptions(): Record<MarginLayout, string> {
  return {
    both: tr("Both sides", "双侧"),
    left: tr("Left only", "仅左侧"),
    right: tr("Right only", "仅右侧"),
  };
}

export type Preferences = {
  annotationFolder: string;
  showMargin: boolean;
  marginLayout: MarginLayout;
  showExternalNotes: boolean;
  fitMarginWidth?: number;
  markStyles?: MarkStyles;
};

export function annotationFolderPath(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const path = value.trim().replaceAll("\\", "/");
  if (path === "/" || path === ".") return "/";
  if (!path || path.startsWith("/") || /^[a-z]:/i.test(path)
    || path.split("/").some((part) => part.startsWith("."))) return;
  return normalizePath(path);
}

export class AnnotationSettings extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private getFolder: () => string,
    private moveTo: (path: string) => Promise<number>,
    private marginLayout: { get: () => MarginLayout; set: (value: MarginLayout) => Promise<void> },
    private externalNotes: { get: () => boolean; set: (value: boolean) => Promise<void> },
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName(tr("Page margin layout", "页边笔记布局"))
      .setDesc(tr("Use one side to give notes more room at the current PDF zoom.", "选择单侧布局，可在当前 PDF 缩放比例下给笔记腾出更多空间。"))
      .addDropdown((dropdown) => dropdown
        .addOptions(marginLayoutOptions())
        .setValue(this.marginLayout.get())
        .onChange(async (value) => {
          if (value !== "both" && value !== "left" && value !== "right") return;
          try {
            await this.marginLayout.set(value);
          } catch (error) {
            dropdown.setValue(this.marginLayout.get());
            new Notice(error instanceof Error ? error.message : String(error));
          }
        }));
    new Setting(containerEl)
      .setName(tr("Show notes from Markdown citations", "显示 Markdown 引用笔记"))
      .setDesc(tr("Show notes from quotes and callouts alongside saved PDF annotations.", "在页边和批注列表中显示外部 Markdown 的引用和 Callout 笔记。"))
      .addToggle((toggle) => toggle.setValue(this.externalNotes.get()).onChange(async (value) => {
        try {
          await this.externalNotes.set(value);
        } catch (error) {
          toggle.setValue(this.externalNotes.get());
          new Notice(error instanceof Error ? error.message : String(error));
        }
      }));
    const control = new Setting(containerEl)
      .setName(tr("Annotation folder", "批注目录"))
      .setDesc(tr(
        "Use a path relative to your vault, or / for the vault root. Applying moves the annotation files to that folder.",
        "填写相对于 vault 根目录的路径，填写 / 则使用根目录。应用后会把现有批注文件迁过去。",
      ));
    control.addText((text) => {
      text.setValue(this.getFolder()).setPlaceholder(defaultAnnotationFolder);
      text.inputEl.setAttribute("aria-label", tr("Annotation folder", "批注目录"));
      control.addButton((button) => button
        .setButtonText(tr("Apply and move", "应用并迁移"))
        .setCta()
        .onClick(async () => {
          const next = annotationFolderPath(text.getValue());
          if (!next) {
            new Notice(tr("Enter a visible folder within this vault.", "请输入 vault 内的可见目录。"));
            return;
          }
          if (next === this.getFolder()) {
            text.setValue(next);
            return;
          }

          text.setDisabled(true);
          button.setDisabled(true).setButtonText(tr("Moving…", "迁移中…"));
          try {
            const count = await this.moveTo(next);
            text.setValue(this.getFolder());
            new Notice(tr(
              "Annotation folder set to " + next + ". Moved " + count + " files.",
              "批注目录已设为 " + next + "，迁移了 " + count + " 个文件。",
            ));
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
          } finally {
            text.setDisabled(false);
            button.setDisabled(false).setButtonText(tr("Apply and move", "应用并迁移"));
          }
        }));
    });
  }
}
