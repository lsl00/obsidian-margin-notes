import { setIcon, setTooltip } from "obsidian";

export function iconButton(parent: HTMLElement, icon: string, label: string, action: () => void): HTMLButtonElement {
  const button = parent.createEl("button", { cls: "pmn-icon clickable-icon", attr: { type: "button", "aria-label": label } });
  setIcon(button, icon);
  setTooltip(button, label);
  button.addEventListener("click", action);
  return button;
}
