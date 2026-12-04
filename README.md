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

## Keeping secrets off the site

The site is public (anyone with the link can read it), so decide what goes up:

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

Command-line overrides: `--vault`, `--site`, `--title`, `--out`, `--draft`, `--build-only`.
