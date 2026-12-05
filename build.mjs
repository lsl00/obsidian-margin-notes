import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const out = "dist/pdf-margin-notes";
await mkdir(out, { recursive: true });
await build({
  entryPoints: ["src/main.ts"],
  outfile: `${out}/main.js`,
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  target: "es2022",
  minify: true,
  legalComments: "linked",
});
await Promise.all(["manifest.json", "styles.css", "LICENSE"].map((name) => cp(name, `${out}/${name}`)));

const licenses = [
  "pdf-lib/LICENSE.md",
  "@pdf-lib/standard-fonts/LICENSE.md",
  "@pdf-lib/upng/LICENSE",
  "pako/LICENSE",
  "tslib/LICENSE.txt",
];
const notices = await Promise.all(licenses.map(async (file) =>
  file + "\n\n" + await readFile("node_modules/" + file, "utf8"),
));
await writeFile(`${out}/THIRD-PARTY-LICENSES.txt`, notices.join("\n\n"));
