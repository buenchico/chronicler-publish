# Chronicler -> Netlify in one command

Chronicler keeps your notes as plain Markdown files and has no web export of its own,
so this folder does it for you: it turns your vault into a small static website
(page list, search filter, infoboxes, images, wikilinks) and deploys it to Netlify.

## One-time setup (same on Windows and Linux)

1. Install **Node.js 20 or newer** from https://nodejs.org
2. Open `publish.config.json` and set `"vault"` to your Chronicler vault folder.
   Use forward slashes, even on Windows: `"C:/Users/you/Documents/MyWorld"`
3. Connect Netlify. In a terminal inside this folder:
   ```
   npx netlify-cli login
   npx netlify-cli sites:create
   ```
   Copy the **Site ID** it prints into `"siteId"` in `publish.config.json`.
   (Already have a site? Netlify dashboard -> Site configuration -> Site ID.)

## Publishing (the one action)

| Where | Do this |
|---|---|
| Windows | double-click `publish.cmd` |
| Linux | `./publish.sh` |
| Anywhere | `npm run deploy` |

The first run installs dependencies and downloads the Netlify CLI, so it takes a minute.
After that it is a few seconds. Other commands: `npm run draft` (preview deploy at a
temporary URL), `npm run build` (just build `./dist`, open `dist/index.html` to look).

Running unattended? Set the `NETLIFY_AUTH_TOKEN` environment variable (a personal access
token from Netlify) and no login is needed.

## Download the Chronicler project

To add a **Download Chronicler Project** button to every generated content page,
add this setting to your existing `publish.config.json` (with the appropriate JSON comma):

```json
"downloadProject": true
```

Run the usual build or deploy command. The publisher creates
`dist/_pub/chronicler-project.zip` from the original vault, not the generated HTML.
The button is in the desktop sidebar and the mobile header. It works on nested
pages and on a static Netlify site without a server or extra dependencies.
Extract the ZIP, then open the extracted vault folder in Chronicler.

**This is a filtered player copy, not a backup of the complete GM vault.**
The download uses the same `exclude` rules, `publish: false` frontmatter and
published Markdown/media allowlist as the website. `||spoilers||` are replaced
with `REDACTED` in the Markdown (including frontmatter, standalone lines and
multiline spans), even when the website uses `"spoilers": "click"`.
Hidden files and directories (including `.chronicler`, `.git`, `.env`),
`node_modules`, unsupported file types and empty folders are omitted. Project
preferences, Pro metadata and other hidden settings are therefore not preserved;
open/import the extracted Markdown folder in Chronicler and recreate settings if needed.

The exporter cannot identify secrets in unmarked prose, filenames, link labels,
images, PDFs, other media or metadata embedded in those files. Every supported
media file outside excluded folders is included, even if no public note links to it.
Put private media and notes in an excluded folder, or explicitly exclude them.
Inspect the ZIP before deploying. `"spoilers": "click"` still exposes spoilers on
the website itself; use `"spoilers": "strip"` for a public player site.
Unclosed spoiler delimiters, ambiguous double pipes in pipe-prefixed table rows,
and malformed frontmatter fail the build rather than risk leaking text. Use `| |`
for an empty table cell. The same strict spoiler redaction is used by the HTML
site in strip mode. Fix the indicated note and rebuild if publication stops.

The setting defaults to `false`; disable it and redeploy to remove the download
from the current site. If you previously deployed the unfiltered ZIP, remove old
Netlify deploys containing it where possible. Already downloaded or cached copies
cannot be recalled. A failed build does not replace any previously deployed site.

The archive is rebuilt on each publish. Close Chronicler or avoid editing during
publication for a consistent snapshot. The ZIP uses stored entries (no compression),
with a limit of under 4 GiB and 65,534 entries; the build fails rather than silently
omitting oversized files, symbolic links, junctions or unreadable files.
Names containing backslashes or colons are rejected for cross-platform safety. Hosting
limits may be lower. No extra npm package or external ZIP command is required.

To run the automated download regression test after installing dependencies:

```sh
node --test tests/project-download.test.mjs
```

## Keeping secrets off the site

The site is public (anyone with the link can read it), so decide what goes up.
The following filters apply to the HTML site and the optional player-project ZIP
(except that ZIP spoilers are always removed):

- `"exclude"` in the config: folders or files that are never published. Supports
  names (`"GM Secrets"`), paths (`"Campaign/Notes"`) and globs (`"**/*-private.md"`).
- `publish: false` in a page's frontmatter keeps just that page off the site.
- `||spoilers||` are **removed** from the published pages by default, because click-to-reveal
  text is still readable in the page source. Set `"spoilers": "click"` only if that is fine.
- Pages ask search engines not to index them (`"noindex": true`). That is a request, not
  protection. For real access control use Netlify's password protection or Identity.

The build prints what it kept private and lists broken links or missing images.

## What is converted

Wikilinks (`[[Page]]`, `[[Page|text]]`, `[[Page#Header]]`), images (`![[pic.png]]`, infobox
`image:`, including carousels), infobox fields and tags, tables, `{{insert: Page}}`
(with `title=`, `hidden`, `borderless`, `centered`), galleries/carousels/float classes,
single-line footnotes, and your folders as the page list.

Not converted: Chronicler Pro features (maps, timelines, family trees), canvases, math,
infobox `layout:` rules, your Chronicler theme and CSS snippets (the site has its own look,
light and dark), backlinks, tag pages.

## Config reference

| Key | Meaning |
|---|---|
| `vault` | Path to your Chronicler vault |
| `siteId` | Netlify Site ID or site name |
| `title` | Site title |
| `home` | Page to use as the front page (default: `Index`/`Home`/`README` at the vault root, else an auto index) |
| `exclude` | List of folders/files/globs to keep off the site |
| `spoilers` | `"strip"` (default) or `"click"` |
| `noindex` | `true` (default) asks search engines not to index |
| `out` | Build folder (default `dist`) |
| `downloadProject` | `true` enables the filtered player-project ZIP; defaults to `false` |

Command-line overrides: `--vault`, `--site`, `--title`, `--out`, `--draft`, `--build-only`.
