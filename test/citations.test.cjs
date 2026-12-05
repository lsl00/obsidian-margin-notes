const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildSync } = require("esbuild");

function load(entry) {
  const { text } = buildSync({
    entryPoints: [entry], bundle: true, platform: "node", write: false, external: ["obsidian"],
  }).outputFiles[0];
  const mod = { exports: {} };
  const obsidian = {
    getLanguage: () => "en",
    parseLinktext: (link) => {
      const hash = link.indexOf("#");
      return hash < 0 ? { path: link, subpath: "" } : { path: link.slice(0, hash), subpath: link.slice(hash) };
    },
  };
  new Function("module", "require", text)(mod, (name) => name === "obsidian" ? obsidian : require(name));
  return mod.exports;
}

const { Backlinks, referencedNotes, sourcesForMark } = load("src/citations.ts");
const { quoteReader } = load("src/external-quotes.ts");

function reference(original, line, col) {
  return {
    original,
    link: original.slice(2, -2),
    position: { start: { line, col }, end: { line, col: col + original.length } },
  };
}

test("quote parsing removes the real link and preserves an identical inline code example", () => {
  const link = "[[Book.pdf#page=1&selection=0,0,0,2]]";
  const first = "> [!quote] " + link;
  const example = String.fromCharCode(96) + link + String.fromCharCode(96);
  const second = "> Compare " + example + " with " + link;
  const quote = quoteReader([first, second], [
    reference(link, 0, first.indexOf(link)),
    reference(link, 1, second.lastIndexOf(link)),
  ])(0);
  assert.equal(quote.note, "Compare " + example + " with");
});

test("resolves each vault link once between changes and reindexes a moved source", () => {
  const book = { path: "Books/Book.pdf" };
  const duplicate = { path: "Other/Book.pdf" };
  const source = { path: "Books/Note.md", extension: "md" };
  let count = 0;
  const backlinks = new Backlinks({
    metadataCache: {
      getFirstLinkpathDest(_path, from) {
        count++;
        return from.startsWith("Books/") ? book : duplicate;
      },
    },
  }, () => {});
  const link = "[[Book.pdf#page=1&selection=0,0,0,2]]";
  backlinks.update(source, { links: [reference(link, 0, 0)] }, link);
  assert.equal(backlinks.forPdf(book, []).length, 1);
  for (let index = 0; index < 10; index++) {
    assert.equal(backlinks.forPdf(book, []).length, 1);
    assert.equal(backlinks.forPdf(duplicate, []).length, 0);
  }
  assert.equal(count, 1);
  source.path = "Other/Note.md";
  backlinks.invalidateDestinations();
  assert.equal(backlinks.forPdf(book, []).length, 0);
  assert.equal(backlinks.forPdf(duplicate, []).length, 1);
  backlinks.remove(source);
  assert.equal(backlinks.forPdf(duplicate, []).length, 0);
  assert.equal(count, 2);
});

test("groups repeated links in the same callout without duplicating an export area", () => {
  const pdf = { path: "Book.pdf" };
  const source = { path: "Note.md", extension: "md" };
  const backlinks = new Backlinks({ metadataCache: { getFirstLinkpathDest: () => pdf } }, () => {});
  const link = "[[Book.pdf#page=1&selection=0,0,0,2]]";
  const title = "> [!quote] " + link + " · " + link;
  backlinks.update(source, {
    links: [reference(link, 0, title.indexOf(link)), reference(link, 0, title.lastIndexOf(link))],
  }, title + "\n> > Excerpt\n>\n> Commentary");
  const notes = referencedNotes(backlinks.forPdf(pdf, []));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].note, "Commentary");
  assert.equal(notes[0].areas.length, 1);
});

test("matches a block link by file when synchronized annotation files share an ID", () => {
  const pdf = { path: "Book.pdf" };
  const first = { path: "Notes/First.annotations.md" };
  const second = { path: "Notes/Second.annotations.md" };
  const source = { path: "Source.md", extension: "md" };
  const backlinks = new Backlinks({ metadataCache: { getFirstLinkpathDest: () => first } }, () => {});
  const link = "[[Notes/First.annotations#^anno-a]]";
  backlinks.update(source, { links: [reference(link, 0, 0)] }, link);
  const mark = { id: "anno-a", file: first, color: "#ffd54f", areas: [{ page: 1, rects: [[1, 2, 3, 4]] }] };
  const copy = { ...mark, file: second };
  const refs = backlinks.forPdf(pdf, [mark, copy]);
  assert.equal(sourcesForMark(mark, refs).length, 1);
  assert.equal(sourcesForMark(copy, refs).length, 0);
});
