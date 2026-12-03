import { getLanguage } from "obsidian";

export function tr(english: string, chinese: string): string {
  return getLanguage().toLowerCase().startsWith("zh") ? chinese : english;
}
