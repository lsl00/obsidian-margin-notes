import { tr } from "./locale";
import type { Rect } from "./notes";

export const textStyles = [
  { kind: "highlight", icon: "highlighter", label: () => tr("Highlight", "文字高亮") },
  { kind: "underline", icon: "underline", label: () => tr("Underline", "下划线") },
  { kind: "strikeout", icon: "strikethrough", label: () => tr("Strikethrough", "删除线") },
] as const;

export type TextStyle = typeof textStyles[number]["kind"];
export const defaultTextLineWidths = { underline: 0.5, strikeout: 1 };

export function isTextStyle(value: unknown): value is TextStyle {
  return textStyles.some((style) => style.kind === value);
}

export function annotationLabel(kind: TextStyle | "rectangle"): string {
  return kind === "rectangle" ? tr("Rectangle", "矩形") : textStyles.find((style) => style.kind === kind)!.label();
}

export function textMarkBounds(rect: Rect, style: TextStyle, rotation: number, lineWidth?: number): Rect {
  if (style === "highlight") return rect;
  const [left, bottom, right, top] = rect;
  const angle = ((rotation % 360) + 360) % 360;
  const vertical = angle === 90 || angle === 270;
  const lo = vertical ? left : bottom;
  const hi = vertical ? right : top;
  const thickness = Math.min(lineWidth ?? defaultTextLineWidths[style], hi - lo);
  const start = style === "strikeout" ? (lo + hi - thickness) / 2
    : angle === 90 || angle === 180 ? hi - thickness : lo;
  return vertical ? [start, bottom, start + thickness, top] : [left, start, right, start + thickness];
}

export function quadPoints([x1, y1, x2, y2]: Rect, rotation: number): number[] {
  switch (((rotation % 360) + 360) % 360) {
    case 90: return [x1, y1, x1, y2, x2, y1, x2, y2];
    case 180: return [x2, y1, x1, y1, x2, y2, x1, y2];
    case 270: return [x2, y2, x2, y1, x1, y2, x1, y1];
    default: return [x1, y2, x2, y2, x1, y1, x2, y1];
  }
}
