import { App, OpenViewState, parseLinktext, Platform, WorkspaceLeaf, WorkspaceParent, WorkspaceTabs } from "obsidian";

// Let Obsidian apply the original page and selection fragment in the chosen pane.
type LinkLeaf = WorkspaceLeaf & {
  openLinkText(linktext: string, sourcePath: string, state?: OpenViewState): Promise<void>;
};

export function openPdfLinkInLeaf(leaf: WorkspaceLeaf, linktext: string, sourcePath: string, state?: OpenViewState): Promise<void> {
  return (leaf as LinkLeaf).openLinkText(linktext, sourcePath, state);
}

export function installPdfLinkRouting(app: App): () => void {
  const { workspace } = app;
  const original = workspace.openLinkText;
  let enabled = true;
  const route: typeof original = async function (linktext, sourcePath, newLeaf, viewState) {
    const source = workspace.activeLeaf;
    const { path, subpath } = parseLinktext(linktext);
    if (enabled && Platform.isDesktopApp && !newLeaf && source?.getViewState().type === "markdown"
      && /\.pdf$/i.test(path) && /^#page=\d+(?:&|$)/.test(subpath)) {
      const file = app.metadataCache.getFirstLinkpathDest(path, sourcePath);
      if (file?.extension.toLowerCase() === "pdf") {
        const others = workspace.getLeavesOfType("pdf").filter((leaf) =>
          leaf.parent !== source.parent && leaf.parent instanceof WorkspaceTabs && leaf.getRoot() === source.getRoot(),
        );
        const same = others.find((leaf) => leaf.getViewState().state?.file === file.path);
        // Obsidian's tab groups are accepted at runtime by createLeafInParent.
        const addTab = workspace.createLeafInParent as (parent: WorkspaceParent, index: number) => WorkspaceLeaf;
        const target = same ?? (others[0]
          ? addTab.call(workspace, others[0].parent, -1)
          : workspace.createLeafBySplit(source, "vertical", true));
        await openPdfLinkInLeaf(target, linktext, sourcePath, viewState);
        if (viewState?.active !== false) await workspace.revealLeaf(target);
        return;
      }
    }
    return original.call(workspace, linktext, sourcePath, newLeaf, viewState);
  };
  workspace.openLinkText = route;
  return () => {
    enabled = false;
    if (workspace.openLinkText === route) workspace.openLinkText = original;
  };
}
