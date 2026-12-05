# PDF Margin Notes

[简体中文](README.zh-CN.md)

Annotate PDFs in Obsidian and read your notes beside the passage, table, or figure they refer to. Annotations live in a Markdown file in your vault, so you can edit them, link to them, and sync them with the rest of your notes.

## Screenshots

**Read with annotations in view.** Margin cards connect to marked passages and figures. The PDF Notes sidebar collects them in a searchable list.

![An annotated PDF with margin cards and a searchable PDF Notes sidebar in Obsidian](docs/screenshots/pdf-margin-notes.png)

**Annotate a text selection.** The floating toolbar gives quick access to markup styles, colors, and citation actions.

![Floating PDF selection toolbar with markup styles, colors, note editing, and citation actions](docs/screenshots/selection-tools.png)

**Preview a cited figure.** Hover over a rectangle link in Markdown to see the marked area from the source PDF.

![A cropped diagram preview opened over a rectangle link in a Markdown note](docs/screenshots/rectangle-link-preview.png)

## What you can do

- **Mark up text and figures.** Select text to highlight, underline, or strike it through. Draw rectangles around diagrams and tables. Customize colors and line widths, and choose solid or dashed rectangle borders. Add a Markdown note or save the mark on its own.
- **Keep notes in view.** Show cards on either or both sides of the PDF, with lines connecting them to their annotations. In a one-sided layout, enable **Fit PDF beside notes** and drag the divider to share space between the PDF and its notes. Search the **PDF Notes** sidebar and click a card to jump to its location.
- **Connect PDFs to the rest of your vault.** Copy an annotation block link or share a passage in another note as a quote, callout, or quote inside a callout. The linked passage is highlighted in the PDF. Enable **Show notes from Markdown citations** to see the citing note’s commentary in the margin and sidebar.
- **Preview and share.** Hover over a rectangle link in Markdown to see a crop of the source page. Export a separate PDF with native highlights, underlines, strikeouts, and rectangles. When external citation notes are enabled, you can choose whether to include them.

## Quick start

1. Open a PDF in Obsidian and select text. Use the floating toolbar to choose a markup style and color. Click the pencil to write a note.
2. To mark a figure, click the dashed square in the PDF toolbar and drag a rectangle. Save the annotation, then use **Copy rectangle coordinate link** to reference the figure in Markdown.
3. Use the page-margin layout button beside the rectangle tool to choose a layout. Open **PDF Notes** from the same toolbar for the searchable list.

### Preview a cited figure in Markdown

Hover over a rectangle coordinate link or a rectangle annotation block link in Reading view or Live Preview. The crop is rendered from the original PDF on demand.

## Storage and syncing

PDF Margin Notes creates one `*.annotations.md` file per annotated PDF in `PDF Annotations/` by default. Each annotation has a stable block ID. The source PDF is left untouched when you annotate it. Use **Settings → PDF Margin Notes → Annotation folder** to choose a different directory and migrate existing annotation files.

For Remotely Save over WebDAV, include the annotation folder in your sync configuration and keep the same edition of each PDF at the same vault-relative path on all devices. Concurrent edits to the same PDF’s annotation file follow your sync tool’s conflict handling.

Markdown links using PDF++-style `#page=…&selection=…` or `rect` coordinates can also produce reverse highlights. PDF-embedded annotations remain viewable through Obsidian’s PDF reader.

## Installation

Requires Obsidian **1.11.0** or later. Tested on desktop Obsidian **1.15.1**. Mobile devices have not been tested.

1. Download `pdf-margin-notes.zip` from the [project’s Releases page](https://github.com/lsl00/obsidian-margin-notes/releases).
2. Extract the `pdf-margin-notes` folder into your vault’s `.obsidian/plugins/` directory.
3. Reload Obsidian and enable **PDF Margin Notes** under **Settings → Community plugins**.

To build from source, run `npm ci` and `npm run build`. The installable files are written to `dist/pdf-margin-notes/`. Run `npm test` for the citation regression tests.

## License

Distributed under the [MIT License](LICENSE).
