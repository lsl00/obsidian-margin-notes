import { App, Component, MarkdownRenderer, setIcon, setTooltip } from "obsidian";
import { iconButton } from "./controls";
import { tr } from "./locale";
import { externalSource, rectangleLinkButton, renderReferenceList, sourceNoteButton, type CitationSource, type DisplayNote } from "./citations";
import type { SavedMark } from "./notes";

type Side = "left" | "right";
type Box = { left: number; right: number; top: number; bottom: number };
export type MarginAnchor = { mark: DisplayNote; anchor: Box; sources?: CitationSource[] };

type Lane = { side: Side; width: number; items: MarginAnchor[]; next: number };
type Options = {
  app: App;
  component: Component;
  page: number;
  side?: Side;
  maxWidth?: number;
  room: Record<Side, number>;
  selectedId?: string;
  expanded: { key?: string };
  expandedSources: Set<string>;
  edit: (mark: SavedMark) => void;
  openReference: (reference: CitationSource) => void;
  openList: () => void;
};

const gap = 8;
const svgNamespace = "http://www.w3.org/2000/svg";

export function renderPageCards(layer: HTMLElement, notes: MarginAnchor[], options: Options): void {
  const sides: Side[] = options.side ? [options.side] : ["left", "right"];
  const lanes: Lane[] = sides.map((side) => ({
    side, width: Math.min(options.maxWidth ?? (options.side ? 360 : 284), options.room[side] - 20), items: [], next: 0,
  })).filter((lane) => lane.width >= 144);
  if (!lanes.length) return;

  const pageWidth = layer.clientWidth;
  for (const note of [...notes].sort((a, b) => a.anchor.top - b.anchor.top)) {
    const center = Math.max(0, Math.min(1, (note.anchor.left + note.anchor.right) / (2 * pageWidth)));
    const cost = (lane: Lane) => Math.max(0, lane.next - note.anchor.top) + lane.items.length * 14
      + (lane.side === "left" ? center : 1 - center) * 96;
    const [first, second] = lanes;
    const lane = second && cost(second) < cost(first) ? second : first;
    const lines = Math.ceil(note.mark.note.length / Math.max(16, lane.width / 8));
    lane.next = Math.max(lane.next, note.anchor.top) + 56 + Math.min(120, lines * 18);
    lane.items.push(note);
  }

  const connectors = layer.doc.createElementNS(svgNamespace, "svg");
  connectors.setAttribute("class", "pmn-margin-connectors");
  connectors.setAttribute("aria-hidden", "true");
  layer.prepend(connectors);
  for (const lane of lanes) {
    if (lane.items.length) renderLane(layer, connectors, lane, options);
  }
}

function renderLane(layer: HTMLElement, connectors: SVGSVGElement, lane: Lane, options: Options): void {
  const rail = layer.createDiv({ cls: "pmn-margin is-" + lane.side });
  rail.style.width = lane.width + "px";
  const lines = layer.doc.createElementNS(svgNamespace, "g");
  connectors.append(lines);
  const cards = lane.items.map(({ mark, anchor, sources }) => {
    const card = rail.createDiv({ cls: "pmn-margin-note", attr: { "data-pmn-note-id": mark.id } });
    card.style.setProperty("--pmn-color", mark.color);
    card.toggleClass("is-selected", options.selectedId === mark.id);
    const header = card.createDiv("pmn-margin-header");
    const pageLabel = header.createSpan({ cls: "pmn-margin-page", text: tr("p. " + options.page, "第 " + options.page + " 页") });
    const external = "sourceLine" in mark;
    const activate = () => external ? options.openReference(externalSource(mark)) : options.edit(mark);
    if (external) {
      sourceNoteButton(header, mark, options.openReference, true);
      header.append(pageLabel);
    } else {
      const actions = header.createDiv("pmn-note-actions");
      rectangleLinkButton(actions, mark);
      iconButton(actions, "pencil", tr("Edit annotation", "编辑批注"), activate);
    }
    const body = card.createDiv("pmn-margin-body");
    const key = options.page + ":" + mark.id;
    const expand = (expanded: boolean) => {
      const previous = layer.closest(".pdfViewer")?.querySelector<HTMLElement>(".pmn-margin-note.is-expanded");
      if (previous && previous !== card) setExpanded(previous, false);
      options.expanded.key = expanded ? key : undefined;
      setExpanded(card, expanded);
    };
    if (sources?.length) {
      const details = renderReferenceList(body, sources, options.openReference);
      const remember = () => {
        if (!details.isConnected || details.open === options.expandedSources.has(key)) return;
        if (details.open) {
          options.expandedSources.add(key);
          expand(true);
        } else {
          options.expandedSources.delete(key);
        }
        position();
      };
      details.open = options.expandedSources.has(key);
      details.querySelector("summary")?.addEventListener("click", (event) => {
        // Save the state during the click, before the next PDF render can replace the card.
        event.preventDefault();
        details.open = !details.open;
        remember();
      });
      details.addEventListener("toggle", remember);
    }
    const expansion = iconButton(card, "ellipsis", tr("Expand note", "展开笔记"), () => expand(options.expanded.key !== key));
    expansion.addClass("pmn-margin-expand");
    expansion.setAttribute("aria-expanded", "false");
    expansion.hidden = true;
    card.addEventListener("click", (event) => {
      const element = event.target as Element;
      if (!element.closest("a, button, input, iframe, .pmn-reference-list") && card.win.getSelection()?.isCollapsed !== false) activate();
    });
    if (mark.note.trim()) {
      const rendered = body.createDiv("markdown-rendered");
      void MarkdownRenderer.render(options.app, mark.note, rendered, mark.file.path, options.component)
        .catch(() => { rendered.textContent = mark.note; });
    }
    if (external && mark.quote) body.createEl("blockquote", { cls: "pmn-margin-excerpt", text: mark.quote });
    return { card, body, expansion, mark, anchor, key };
  });

  const more = rail.createEl("button", { cls: "pmn-margin-more", attr: { type: "button" } });
  more.hidden = true;
  more.addEventListener("click", options.openList);

  const position = () => {
    if (!rail.isConnected) return;
    lines.replaceChildren();
    const visibleExpanded = cards.find(({ card }) => card.hasClass("is-expanded"));
    if (visibleExpanded) setExpanded(visibleExpanded.card, false);
    for (const { card, body } of cards) {
      card.hidden = false;
      body.style.removeProperty("--pmn-note-preview");
    }

    const pageHeight = rail.clientHeight;
    const total = cards.reduce((sum, { card }) => sum + card.offsetHeight, gap * (cards.length - 1));
    if (total > pageHeight) {
      const chrome = cards.reduce((sum, { card, body }) => sum + card.offsetHeight - body.clientHeight, 0);
      const cap = Math.max(34, Math.floor((pageHeight - chrome - gap * (cards.length - 1)) / cards.length));
      for (const { body } of cards) body.style.setProperty("--pmn-note-preview", cap + "px");
    }

    const heights = cards.map(({ card }) => card.offsetHeight);
    let occupied = 0;
    let shown = 0;
    for (const height of heights) {
      if (occupied + height > pageHeight) break;
      occupied += height + gap;
      shown++;
    }
    const showMore = shown !== cards.length;
    more.hidden = !showMore;
    const available = showMore ? pageHeight - more.offsetHeight - gap : pageHeight;
    if (showMore) {
      while (shown > 0 && occupied - gap > available) occupied -= heights[--shown] + gap;
      more.setText(tr((cards.length - shown) + " more notes", "另有 " + (cards.length - shown) + " 条笔记"));
    }

    const tops: number[] = [];
    let next = 0;
    for (let i = 0; i < shown; i++) {
      tops[i] = Math.max(cards[i].anchor.top, next);
      next = tops[i] + heights[i] + gap;
    }
    next = available;
    for (let i = shown - 1; i >= 0; i--) {
      tops[i] = Math.min(tops[i], next - heights[i]);
      next = tops[i] - gap;
    }
    for (const [index, { card, body, expansion, mark, anchor }] of cards.entries()) {
      card.hidden = index >= shown;
      if (card.hidden) continue;
      const overflow = body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1;
      card.toggleClass("has-overflow", overflow);
      expansion.hidden = !overflow;
      card.style.top = tops[index] + "px";
      const right = lane.side === "right";
      const cardX = rail.offsetLeft + (right ? 0 : rail.offsetWidth);
      const cardY = tops[index] + 24;
      const anchorX = right ? anchor.right : anchor.left;
      const anchorY = (anchor.top + anchor.bottom) / 2;
      const dx = (anchorX - cardX) * 0.42;
      const path = layer.doc.createElementNS(svgNamespace, "path");
      path.setAttribute("d", `M ${cardX} ${cardY} C ${cardX + dx} ${cardY}, ${anchorX - dx} ${anchorY}, ${anchorX} ${anchorY}`);
      path.setAttribute("stroke", mark.color);
      path.classList.toggle("is-selected", options.selectedId === mark.id);
      lines.append(path);
    }
    const expanded = cards.find(({ key }) => key === options.expanded.key);
    if (expanded && !expanded.card.hidden && !expanded.expansion.hidden) setExpanded(expanded.card, true);
  };
  position();
  const resize = new ResizeObserver(position);
  for (const content of rail.querySelectorAll(".pmn-margin-body > .markdown-rendered")) resize.observe(content);
  options.component.register(() => resize.disconnect());
}

function setExpanded(card: HTMLElement, expanded: boolean): void {
  card.toggleClass("is-expanded", expanded);
  const button = card.querySelector<HTMLElement>(".pmn-margin-expand");
  if (!button) return;
  const label = expanded ? tr("Collapse note", "折叠笔记") : tr("Expand note", "展开笔记");
  button.setAttribute("aria-expanded", String(expanded));
  button.setAttribute("aria-label", label);
  setIcon(button, expanded ? "chevron-up" : "ellipsis");
  setTooltip(button, label);
}
