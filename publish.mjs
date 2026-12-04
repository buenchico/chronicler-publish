#!/usr/bin/env node
/**
 * Chronicler vault -> static website -> Netlify, in one command.
 * Same script on Windows, Linux and macOS. Needs Node.js 18 or newer.
 *
 *   npm run deploy                 build the site and publish it to production
 *   npm run draft                  build and publish a draft (preview) deploy
 *   npm run build                  only build ./dist, don't touch Netlify
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import yaml from 'js-yaml';
import { writeProjectZip } from './project-zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';

const die = (msg) => {
  console.error(`\nERROR: ${msg}\n`);
  process.exit(1);
};
const warnings = [];
const warn = (msg) => warnings.push(msg);

// ---------------------------------------------------------------- config ---

const HELP = `
Usage: node publish.mjs [options]

  --vault <folder>   Chronicler vault to publish (overrides publish.config.json)
  --site <id|name>   Netlify site ID or name (overrides publish.config.json)
  --title <text>     Site title
  --out <folder>     Where to build the site (default: ./dist)
  --draft            Deploy a draft/preview instead of production
  --build-only       Build the site but don't deploy
  -h, --help         Show this help

Settings can also live in publish.config.json (see README.md).
`;

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--build-only') o.buildOnly = true;
    else if (a === '--draft') o.draft = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else if (['--vault', '--site', '--title', '--out'].includes(a)) {
      if (argv[i + 1] === undefined) die(`${a} needs a value.`);
      o[a.slice(2)] = argv[++i];
    } else die(`Unknown option: ${a}\n${HELP}`);
  }
  return o;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(HELP);
  process.exit(0);
}

let fileCfg = {};
const cfgPath = path.join(HERE, 'publish.config.json');
if (fs.existsSync(cfgPath)) {
  try {
    fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    die(`publish.config.json isn't valid JSON: ${e.message}\nTip: on Windows write paths with forward slashes, e.g. "C:/Users/me/MyWorld".`);
  }
}

const expandHome = (p) => (p && /^~(?=$|[\\/])/.test(p) ? path.join(os.homedir(), p.slice(1)) : p);

const cfg = {
  vault: expandHome(args.vault || process.env.CHRONICLER_VAULT || fileCfg.vault),
  siteId: args.site || process.env.NETLIFY_SITE_ID || fileCfg.siteId || '',
  title: args.title || fileCfg.title || 'Campaign Notes',
  out: path.resolve(HERE, expandHome(args.out || fileCfg.out || 'dist')),
  home: fileCfg.home || '',
  exclude: Array.isArray(fileCfg.exclude) ? fileCfg.exclude : [],
  spoilers: fileCfg.spoilers === 'click' ? 'click' : 'strip',
  noindex: fileCfg.noindex !== false,
  downloadProject: fileCfg.downloadProject === true,
  draft: !!args.draft,
  buildOnly: !!args.buildOnly,
};

if (!cfg.vault || /^path[\\/]to/i.test(cfg.vault)) {
  die('No vault folder set. Edit "vault" in publish.config.json (the folder you chose when you created your Chronicler vault).');
}
cfg.vault = path.resolve(cfg.vault);
if (!fs.existsSync(cfg.vault) || !fs.statSync(cfg.vault).isDirectory()) {
  die(`Vault folder not found: ${cfg.vault}`);
}
{
  // Resolve existing ancestors too, so an output symlink cannot hide overlap.
  function realLocation(p) {
    if (fs.existsSync(p)) return fs.realpathSync(p);
    return path.join(realLocation(path.dirname(p)), path.basename(p));
  }
  const vault = realLocation(cfg.vault), out = realLocation(cfg.out);
  const contains = (a, b) => {
    const r = path.relative(a, b);
    return r === '' || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
  };
  if (contains(vault, out) || contains(out, vault)) {
    die('The output folder and vault must not overlap.');
  }
}

// --------------------------------------------------------------- helpers ---

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const slug = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-') || 'section';

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

/** URL of `to` as seen from the page written at `from` (both site-relative, posix). */
function relUrl(from, to, hash) {
  const rel = path.posix.relative(path.posix.dirname(from), to) || path.posix.basename(to);
  return encPath(rel) + (hash ? `#${hash}` : '');
}

function globToRegex(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

const excludeRules = cfg.exclude
  .map((p) => String(p).replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
  .filter(Boolean)
  .map((p) => ({ re: globToRegex(p), anySegment: !p.includes('/') }));

function isExcluded(rel) {
  const segs = rel.split('/');
  return excludeRules.some(({ re, anySegment }) => {
    if (anySegment) return segs.some((s) => re.test(s));
    return segs.some((_, i) => re.test(segs.slice(0, i + 1).join('/')));
  });
}

// ----------------------------------------------------------- scan vault ---

const IMG = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp']);
const MEDIA = new Set([...IMG, '.pdf', '.mp3', '.ogg', '.wav', '.m4a', '.mp4', '.webm']);
const SPECIAL_FM = new Set(['title', 'subtitle', 'infobox', 'image', 'tags', 'layout', 'publish']);

const pages = [];
const assets = [];
let skippedExcluded = 0;
let skippedPrivate = 0;

// Redact the source before Markdown/HTML conversion, including frontmatter and
// standalone or multiline spoilers. Ambiguous/unclosed delimiters fail closed.
function stripProjectSpoilers(raw, rel) {
  // In tables, use '| |' for an empty cell rather than the ambiguous '||'.
  if (/^[ \t]*\|(?!\|)[^\r\n]*\|\|/m.test(raw)) {
    die(`${rel}: ambiguous || in a table row. Use | | for empty cells or move spoilers outside the table.`);
  }
  if (/\|{3,}/.test(raw)) die(`${rel}: ambiguous run of pipe characters; refusing to export.`);
  const safe = raw.replace(/\|\|[\s\S]*?\|\|/g, 'REDACTED');
  if (safe.includes('||')) die(`${rel}: unclosed spoiler delimiter; refusing to publish a potentially private note.`);
  return safe;
}

function splitFrontmatter(raw, rel, strict = false) {
  const m = raw.match(/^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/);
  if (!m) {
    if (strict && /^---[ \t]*(?:\r?\n|$)/.test(raw)) die(`${rel}: unclosed frontmatter; refusing to export.`);
    return { fm: {}, body: raw };
  }
  let fm = {};
  try {
    const v = yaml.load(m[1] || '');
    if (v && typeof v === 'object' && !Array.isArray(v)) fm = v;
  } catch (e) {
    if (strict) die(`${rel}: invalid frontmatter; refusing to export.`);
    warn(`${rel}: couldn't read the frontmatter (${e.reason || e.message})`);
  }
  return { fm, body: raw.slice(m[0].length) };
}

function addPage(rel) {
  const raw = fs.readFileSync(path.join(cfg.vault, ...rel.split('/')), 'utf8').replace(/^\uFEFF/, '');
  const strict = cfg.downloadProject || cfg.spoilers === 'strip';
  const original = splitFrontmatter(raw, rel, strict);
  if (Object.entries(original.fm).some(([k, v]) => k.toLowerCase() === 'publish' && String(v).trim().toLowerCase() === 'false')) {
    skippedPrivate++;
    return;
  }
  const safeRaw = strict ? stripProjectSpoilers(raw, rel) : raw;
  const { fm, body } = cfg.spoilers === 'strip' ? splitFrontmatter(safeRaw, rel, true) : original;
  if (cfg.downloadProject) splitFrontmatter(safeRaw, rel, true);
  const stem = path.posix.basename(rel).replace(/\.(md|markdown)$/i, '');
  pages.push({
    rel,
    safeRaw,
    stem,
    fm,
    body,
    title: String(fm.title ?? stem),
    out: rel.replace(/\.(md|markdown)$/i, '.html'),
  });
}

function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue; // .chronicler, .git, .obsidian ...
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (isExcluded(r)) {
      skippedExcluded++;
      continue;
    }
    let isDir = e.isDirectory();
    let isFile = e.isFile();
    if (e.isSymbolicLink()) {
      if (cfg.downloadProject) die(`Cannot archive a symbolic link or junction: ${r}`);
      try {
        const s = fs.statSync(path.join(dir, e.name));
        isDir = s.isDirectory();
        isFile = s.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) walk(path.join(dir, e.name), r);
    else if (isFile) {
      const ext = path.posix.extname(r).toLowerCase();
      if (ext === '.md' || ext === '.markdown') addPage(r);
      else if (MEDIA.has(ext)) {
        const name = path.posix.basename(r);
        assets.push({ rel: r, name, ext, stem: name.slice(0, -ext.length) });
      }
    }
  }
}

walk(cfg.vault, '');
if (!pages.length) die(`No Markdown pages found in ${cfg.vault}. Is this the right folder?`);

// Lookup tables (shallower files win when names clash).
const byDepth = (a, b) => a.rel.split('/').length - b.rel.split('/').length;
const pageKey = new Map();
for (const p of [...pages].sort(byDepth)) {
  for (const k of [p.stem, p.title, p.rel.replace(/\.(md|markdown)$/i, '')]) {
    const key = k.toLowerCase();
    if (!pageKey.has(key)) pageKey.set(key, p);
  }
}
const assetByRel = new Map();
const assetByName = new Map();
const assetByStem = new Map();
for (const a of [...assets].sort(byDepth)) {
  assetByRel.set(a.rel.toLowerCase(), a);
  if (!assetByName.has(a.name.toLowerCase())) assetByName.set(a.name.toLowerCase(), a);
  if (!assetByStem.has(a.stem.toLowerCase())) assetByStem.set(a.stem.toLowerCase(), a);
}

function findPage(name) {
  const k = name.trim().replace(/\.(md|markdown)$/i, '').replace(/\\/g, '/').toLowerCase();
  return pageKey.get(k) || pageKey.get(k.replace(/^\.?\//, ''));
}

function findAsset(name, fromPage) {
  const n = name.trim().replace(/\\/g, '/');
  const k = n.toLowerCase();
  if (fromPage) {
    const near = path.posix.normalize(path.posix.join(path.posix.dirname(fromPage.rel), n)).toLowerCase();
    if (assetByRel.has(near)) return assetByRel.get(near);
  }
  return (
    assetByRel.get(k) ||
    assetByName.get(path.posix.basename(k)) ||
    assetByStem.get(path.posix.basename(k)) ||
    undefined
  );
}

// Home page: configured one, else index / home / readme at the vault root.
let homePage = cfg.home ? findPage(cfg.home) : undefined;
if (cfg.home && !homePage) warn(`"home" is set to "${cfg.home}" but no such page was found.`);
if (!homePage) {
  for (const n of ['index', 'home', 'readme']) {
    homePage = pages.find((p) => !p.rel.includes('/') && p.stem.toLowerCase() === n);
    if (homePage) break;
  }
}
if (homePage) homePage.out = 'index.html';

// ------------------------------------------------------------- rendering ---

marked.use({
  gfm: true,
  renderer: {
    heading({ tokens, depth, text }) {
      return `<h${depth} id="${slug(text)}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    },
  },
});

function parseInsertOpts(raw) {
  const o = {};
  for (const part of (raw || '').split('|').map((s) => s.trim()).filter(Boolean)) {
    const t = part.match(/^title\s*=\s*"([^"]*)"$/i);
    if (t) o.title = t[1];
    else o[part.toLowerCase()] = true;
  }
  return o;
}

/**
 * Chronicler syntax -> HTML/Markdown that `marked` understands.
 * `env`: { host, page, depth, stack, inserts, footnotes }
 *   host = the page being written (links are relative to it)
 *   page = the page the text came from (used to find nearby images)
 */
function transform(md, env) {
  // Leave code blocks / inline code untouched.
  return md
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g)
    .map((seg, i) => (i % 2 ? seg : transformText(seg, env)))
    .join('');
}

function transformText(s, env) {
  // Footnote definitions (single-line):  [^1]: text
  s = s.replace(/^\[\^([^\]\s]+)\]:[ \t]*(.*)$/gm, (_, id, text) => {
    env.footnotes.push({ id, raw: text });
    return '';
  });

  // {{insert: Page | title="..." | hidden | borderless | centered}}
  s = s.replace(/\{\{\s*insert:\s*([^|}]+?)\s*((?:\|[^}]*)?)\}\}/gi, (_, name, optStr) => {
    const target = findPage(name);
    const o = parseInsertOpts(optStr);
    let html;
    if (!target) {
      warn(`${env.page.rel}: insert not found (or it's excluded/private): ${name.trim()}`);
      html = `<p class="broken">Missing insert: ${esc(name.trim())}</p>`;
    } else if (env.stack.includes(target) || env.depth >= 3) {
      html = `<p class="broken">Insert skipped (loop or too deeply nested): ${esc(target.title)}</p>`;
    } else {
      const inner = renderMd(target.body, {
        host: env.host,
        page: target,
        depth: env.depth + 1,
        stack: [...env.stack, target],
        inserts: [],
        footnotes: env.footnotes,
      });
      const cls = ['insert', o.borderless && 'borderless', o.centered && 'centered'].filter(Boolean).join(' ');
      const title = o.title ?? target.title;
      if (o.hidden) html = `<details class="${cls}"><summary>${esc(title)}</summary>${inner}</details>`;
      else if (o.borderless) html = `<div class="${cls}">${inner}</div>`;
      else html = `<aside class="${cls}"><div class="insert-title">${esc(title)}</div>${inner}</aside>`;
    }
    env.inserts.push(html);
    return `\n\n@@INSERT${env.inserts.length - 1}@@\n\n`;
  });

  // ![[image.png]]  /  ![[image.png|300]]
  s = s.replace(/!\[\[([^\]|]+?)(?:\|([^\]]*?))?\]\]/g, (_, name, opt) => {
    const a = findAsset(name, env.page);
    if (!a) {
      warn(`${env.page.rel}: file not found: ${name.trim()}`);
      return `<span class="broken">${esc(name.trim())}</span>`;
    }
    const src = relUrl(env.host.out, a.rel);
    if (!IMG.has(a.ext)) return `<a href="${src}">${esc(a.name)}</a>`;
    const o = (opt || '').trim();
    const width = /^\d+$/.test(o) ? ` width="${o}"` : '';
    const alt = o && !/^\d+(x\d+)?$/.test(o) ? o : a.stem;
    return `<img data-ok src="${src}" alt="${esc(alt)}"${width} loading="lazy">`;
  });

  // [[Page]]  [[Page|text]]  [[Page#Header]]   (Chronicler escapes | as \| inside tables)
  s = s.replace(/\[\[([^\]|\\]+?)\\?(?:\|([^\]]*?))?\]\]/g, (_, target, alias) => {
    const hashAt = target.indexOf('#');
    const name = (hashAt === -1 ? target : target.slice(0, hashAt)).trim();
    const hash = hashAt === -1 ? '' : slug(target.slice(hashAt + 1));
    const label = alias && alias.trim() ? alias.trim() : name || target.replace('#', '').trim();
    const html = label.includes('<') ? label : esc(label);
    const page = name ? findPage(name) : env.host;
    if (!page) {
      warn(`${env.page.rel}: broken link [[${target.trim()}]]`);
      return `<span class="broken" title="Page not found">${html}</span>`;
    }
    return `<a class="wikilink" href="${relUrl(env.host.out, page.out, hash)}">${html}</a>`;
  });

  // ||spoilers||  (never inside table rows, where || is just empty cells)
  s = s
    .split('\n')
    .map((line) =>
      /^\s*\|/.test(line)
        ? line
        : line.replace(/\|\|([^|\n]+?)\|\|/g, (_, x) =>
            cfg.spoilers === 'click'
              ? `<span class="spoiler" tabindex="0">${x}</span>`
              : '<span class="redacted" role="img" aria-label="Hidden text">&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span>'
          )
    )
    .join('\n');

  // Footnote references
  s = s.replace(
    /\[\^([^\]\s]+)\](?!:)/g,
    (_, id) => `<sup class="fnref" id="fnref-${esc(id)}"><a href="#fn-${esc(id)}">${esc(id)}</a></sup>`
  );
  return s;
}

function postprocess(html, env) {
  // Images: resolve by name anywhere in the vault, make paths relative to this page.
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    if (tag.includes('data-ok')) return tag.replace(' data-ok', '');
    return tag.replace(/(\ssrc=)(["'])(.*?)\2/i, (m, a, q, src) => {
      if (/^[a-z]:[\\/]/i.test(src)) {
        warn(`${env.page.rel}: image lives outside the vault and can't be published: ${src}`);
        return m;
      }
      if (/^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(src)) return m;
      let decoded = src;
      try {
        decoded = decodeURIComponent(src);
      } catch {
        /* keep raw */
      }
      const asset = findAsset(decoded, env.page);
      if (!asset) {
        warn(`${env.page.rel}: image not found: ${decoded}`);
        return m;
      }
      return `${a}${q}${relUrl(env.host.out, asset.rel)}${q}`;
    });
  });
  // Plain Markdown links to other .md files
  html = html.replace(/href="([^":#]+?)\.(?:md|markdown)(#[^"]*)?"/gi, 'href="$1.html$2"');
  return html;
}

function renderMd(md, env, inline = false) {
  env.inserts = [];
  const t = transform(md, env);
  let html = inline ? marked.parseInline(t) : marked.parse(t);
  html = html
    .replace(/<p>\s*@@INSERT(\d+)@@\s*<\/p>/g, (_, i) => env.inserts[i])
    .replace(/@@INSERT(\d+)@@/g, (_, i) => env.inserts[i]);
  return postprocess(html, env);
}

const newEnv = (page) => ({ host: page, page, depth: 0, stack: [page], inserts: [], footnotes: [] });

function fmValue(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (Array.isArray(v)) return v.map(fmValue).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    return Object.entries(v)
      .map(([k, x]) => `${k}: ${fmValue(x)}`)
      .join('; ');
  }
  return String(v);
}

function infoboxImages(v, page) {
  const figs = [];
  for (const it of Array.isArray(v) ? v : [v]) {
    let file = it;
    let cap = '';
    if (Array.isArray(it)) [file, cap = ''] = it;
    file = String(file ?? '').trim().replace(/^!?\[\[|\]\]$/g, '').split('|')[0].trim();
    if (!file) continue;
    const a = findAsset(file, page);
    if (!a) {
      warn(`${page.rel}: infobox image not found: ${file}`);
      continue;
    }
    figs.push(
      `<figure><img src="${relUrl(page.out, a.rel)}" alt="${esc(cap || page.title)}" loading="lazy">` +
        `${cap ? `<figcaption>${esc(cap)}</figcaption>` : ''}</figure>`
    );
  }
  if (!figs.length) return '';
  return figs.length === 1 ? figs[0] : `<div class="carousel">${figs.join('')}</div>`;
}

function infoboxHtml(page) {
  const fm = page.fm;
  const rich = (v) => {
    const str = fmValue(v);
    return /\n|^\s*</.test(str) ? renderMd(str, newEnv(page)) : renderMd(str, newEnv(page), true);
  };
  const parts = [];
  if (fm.subtitle) parts.push(`<p class="ib-sub">${rich(fm.subtitle)}</p>`);
  if (fm.image) parts.push(infoboxImages(fm.image, page));
  if (fm.infobox) parts.push(`<p class="ib-head">${rich(fm.infobox)}</p>`);

  const rows = Object.entries(fm)
    .filter(([k, v]) => !SPECIAL_FM.has(k.toLowerCase()) && fmValue(v) !== '')
    .map(([k, v]) => {
      const label = k.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
      return `<div class="ib-row"><dt>${esc(label)}</dt><dd>${rich(v)}</dd></div>`;
    });
  if (rows.length) parts.push(`<dl>${rows.join('')}</dl>`);

  const tags = (Array.isArray(fm.tags) ? fm.tags : fm.tags ? [fm.tags] : []).map(String).filter(Boolean);
  if (tags.length) parts.push(`<ul class="tags">${tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`);

  return parts.filter(Boolean).length ? `<aside class="infobox">${parts.join('')}</aside>` : '';
}

function pageBody(page) {
  const env = newEnv(page);
  // Chronicler shows the title itself; drop a duplicate "# Title" at the top of the body.
  const body = page.body.replace(/^\s*#\s+(.+?)[ \t]*\r?\n/, (m, h) =>
    h.trim().toLowerCase() === page.title.toLowerCase() ? '' : m
  );
  let html = renderMd(body, env);
  if (env.footnotes.length) {
    const items = env.footnotes
      .map(
        (f) =>
          `<li id="fn-${esc(f.id)}">${renderMd(f.raw, { ...newEnv(page), depth: 9 }, true)} ` +
          `<a class="back" href="#fnref-${esc(f.id)}" aria-label="Back to text">&#8617;</a></li>`
      )
      .join('');
    html += `<section class="footnotes"><hr><ol>${items}</ol></section>`;
  }
  return html;
}

// ------------------------------------------------------------ site shell ---

const CSS = `
:root{color-scheme:light dark;--bg:#f2f4f2;--surface:#e7ece9;--ink:#1c2326;--muted:#58686c;--rule:#c8d2cf;--accent:#1d6b66;--broken:#a23b2a;
--serif:"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif;--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#121719;--surface:#1b2326;--ink:#dde5e3;--muted:#93a3a6;--rule:#2c383b;--accent:#6cc4bb;--broken:#e08a76}}
*{box-sizing:border-box}
html{scroll-padding-top:4rem}
body{margin:0;background:var(--bg);color:var(--ink);font:1.0625rem/1.65 var(--serif)}
a{color:var(--accent)}
a:focus-visible,button:focus-visible,input:focus-visible,summary:focus-visible,.spoiler:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.top{display:none;position:sticky;top:0;z-index:5;align-items:center;gap:1rem;padding:.6rem 1rem;background:var(--surface);border-bottom:1px solid var(--rule);font-family:var(--sans)}
.top .site{font-weight:600;color:var(--ink);text-decoration:none}
.top button{font:inherit;padding:.3rem .7rem;border:1px solid var(--rule);border-radius:4px;background:var(--bg);color:var(--ink)}
.shell{display:grid;grid-template-columns:18rem minmax(0,1fr);min-height:100vh}
.side{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;padding:1rem;background:var(--surface);border-right:1px solid var(--rule);font:.9375rem/1.4 var(--sans)}
.side .brand{display:block;margin:0 0 .75rem;font:600 1.1rem var(--serif);color:var(--ink);text-decoration:none}
.project-download{display:block;padding:.55rem .7rem;margin:0 0 .75rem;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:var(--bg);font:600 .875rem/1.3 var(--sans);text-align:center;text-decoration:none}
.project-download:hover{text-decoration:underline}
.top .project-download{margin:0;margin-left:auto}
.side input{width:100%;padding:.45rem .6rem;margin-bottom:.75rem;border:1px solid var(--rule);border-radius:4px;background:var(--bg);color:var(--ink);font:inherit}
.side ul{list-style:none;margin:0;padding:0}
.side li a{display:block;padding:.2rem .4rem;border-radius:3px;color:var(--ink);text-decoration:none}
.side li a:hover{background:var(--rule)}
.side li a[aria-current=page]{background:var(--accent);color:var(--bg);font-weight:600}
.side details{margin:.15rem 0}
.side summary{cursor:pointer;padding:.25rem .2rem;color:var(--muted);font-weight:600}
.side details ul{margin-left:.6rem;border-left:1px solid var(--rule);padding-left:.3rem}
main{padding:2rem clamp(1rem,4vw,3rem) 4rem}
article{max-width:50rem;margin:0 auto}
h1,h2,h3,h4{line-height:1.2;margin:1.8em 0 .5em}
h1{font-size:2.1rem;margin-top:0}
h2{font-size:1.5rem;border-bottom:1px solid var(--rule);padding-bottom:.2em}
h3{font-size:1.2rem}
hr{border:0;border-top:1px solid var(--rule);margin:2rem 0}
img{max-width:100%;height:auto}
table{border-collapse:collapse;margin:1rem 0;max-width:100%;display:block;overflow-x:auto}
th,td{border:1px solid var(--rule);padding:.4rem .7rem;text-align:left}
th{background:var(--surface)}
blockquote{margin:1rem 0;padding:.1rem 1rem;border-left:3px solid var(--accent);color:var(--muted)}
code{font-size:.9em;background:var(--surface);padding:.1em .3em;border-radius:3px}
pre{overflow:auto;background:var(--surface);padding:1rem;border-radius:4px}
pre code{background:none;padding:0}
.broken{color:var(--broken);text-decoration:underline dotted}
.infobox{float:right;width:19rem;max-width:100%;margin:0 0 1.25rem 1.5rem;padding:.9rem;background:var(--surface);border:1px solid var(--rule);border-radius:4px;font:.9375rem/1.45 var(--sans)}
.infobox figure{margin:0 0 .75rem}
.infobox figcaption{color:var(--muted);font-size:.85rem;text-align:center}
.infobox .ib-sub{margin:0 0 .6rem;color:var(--muted);font-style:italic}
.infobox .ib-head{margin:.6rem 0;font-weight:600;text-align:center}
.infobox dl{margin:0}
.ib-row{display:grid;grid-template-columns:7rem 1fr;gap:.5rem;padding:.3rem 0;border-top:1px solid var(--rule)}
.ib-row dt{color:var(--muted)}
.ib-row dd{margin:0;overflow-wrap:anywhere}
.tags{display:flex;flex-wrap:wrap;gap:.35rem;list-style:none;margin:.75rem 0 0;padding:0}
.tags li{padding:.1rem .55rem;border:1px solid var(--rule);border-radius:99px;font-size:.85rem;color:var(--muted)}
.insert{margin:1.25rem 0;padding:.75rem 1rem;border:1px solid var(--rule);border-radius:4px;background:var(--surface);overflow:auto}
.insert.borderless{border:0;background:none;padding:0}
.insert.centered{text-align:center}
.insert-title{font:600 1rem var(--sans);margin-bottom:.4rem}
.insert summary{cursor:pointer;font:600 1rem var(--sans)}
.redacted{display:inline-block;width:5em;height:1em;vertical-align:-.15em;background:var(--ink);border-radius:2px}
.spoiler{background:var(--ink);color:transparent;border-radius:2px;cursor:pointer}
.spoiler.open{background:var(--surface);color:inherit}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:.75rem;margin:1rem 0}
.gallery img{width:100%;height:var(--gallery-height,12rem);object-fit:cover;border-radius:3px}
.gallery.small img{height:8rem}.gallery.large img{height:20rem}.gallery.portrait img{aspect-ratio:2/3;height:auto}.gallery.landscape img{aspect-ratio:16/9;height:auto}
.gallery figure,.carousel figure{margin:0}
.gallery figcaption,.carousel figcaption{font-size:.85rem;color:var(--muted);text-align:center}
.carousel{display:flex;gap:.75rem;overflow-x:auto;scroll-snap-type:x mandatory;margin:1rem 0}
.carousel>*{flex:0 0 min(100%,28rem);scroll-snap-align:start}
.carousel img{height:18rem;width:100%;object-fit:contain}
.carousel.small img{height:9rem}.carousel.large img{height:28rem}
.infobox .carousel>*{flex-basis:100%}
.float-container::after{content:"";display:block;clear:both}
.float-left{float:left;margin:0 1rem 1rem 0}.float-right{float:right;margin:0 0 1rem 1rem}
.footnotes{font-size:.9rem;color:var(--muted)}
.fnref{font-size:.75em}
.index-group{margin-top:1.5rem}
@media (max-width:52rem){
 .top{display:flex;flex-wrap:wrap;gap:.5rem}
 .shell{display:block}
 .side{display:none;position:static;height:auto;border-right:0;border-bottom:1px solid var(--rule)}
 body.nav-open .side{display:block}
 .side .brand,.side .project-download{display:none}
 .infobox{float:none;width:auto;margin:0 0 1.25rem}
}
@media print{.side,.top{display:none}.shell{display:block}}
`;

const SITE_JS = `
(function () {
  var b = document.body, root = b.dataset.root || '', cur = b.dataset.path || '';
  var nav = window.PUB_NAV || [], tree = document.getElementById('tree'), q = document.getElementById('q');
  function enc(p) { return p.split('/').map(encodeURIComponent).join('/'); }
  var groups = {}, order = [];
  nav.forEach(function (n) { var g = n[2] || ''; if (!groups[g]) { groups[g] = []; order.push(g); } groups[g].push(n); });
  var items = [];
  function link(n) {
    var li = document.createElement('li'), a = document.createElement('a');
    a.href = root + enc(n[1]); a.textContent = n[0];
    if (n[1] === cur) a.setAttribute('aria-current', 'page');
    li.appendChild(a); items.push({ li: li, title: n[0].toLowerCase(), cur: n[1] === cur });
    return li;
  }
  var blocks = [];
  order.forEach(function (g) {
    var ul = document.createElement('ul');
    groups[g].forEach(function (n) { ul.appendChild(link(n)); });
    if (!g) { tree.appendChild(ul); blocks.push({ el: ul, ul: ul }); return; }
    var d = document.createElement('details'), s = document.createElement('summary');
    s.textContent = g; d.appendChild(s); d.appendChild(ul);
    if (groups[g].some(function (n) { return n[1] === cur; })) d.open = true;
    tree.appendChild(d); blocks.push({ el: d, ul: ul, details: d, wasOpen: d.open });
  });
  q.addEventListener('input', function () {
    var v = q.value.trim().toLowerCase();
    items.forEach(function (i) { i.li.hidden = !!v && i.title.indexOf(v) === -1; });
    blocks.forEach(function (bl) {
      var any = Array.prototype.some.call(bl.ul.children, function (li) { return !li.hidden; });
      bl.el.hidden = !any;
      if (bl.details) bl.details.open = v ? any : bl.wasOpen;
    });
  });
  document.querySelectorAll('.spoiler').forEach(function (el) {
    function t() { el.classList.toggle('open'); }
    el.addEventListener('click', t);
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t(); } });
  });
  var m = document.querySelector('.top button');
  if (m) m.addEventListener('click', function () { b.classList.toggle('nav-open'); });
})();
`;

const robots = cfg.noindex ? '<meta name="robots" content="noindex, nofollow">\n' : '';

const projectZipPath = '_pub/chronicler-project.zip';
function downloadLink(root) {
  return cfg.downloadProject
    ? `<a class="project-download" href="${root}${projectZipPath}" download="chronicler-project.zip">Download Chronicler Project</a>`
    : '';
}

function shell(page, bodyHtml, infobox) {
  const depth = page.out.split('/').length - 1;
  const root = '../'.repeat(depth);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${robots}<title>${esc(page.title)} - ${esc(cfg.title)}</title>
<link rel="stylesheet" href="${root}_pub/site.css">
</head>
<body data-root="${root}" data-path="${esc(page.out)}">
<header class="top"><button type="button" aria-label="Show or hide the page list">Pages</button><a class="site" href="${root}index.html">${esc(cfg.title)}</a>${downloadLink(root)}</header>
<div class="shell">
<nav class="side" aria-label="Pages"><a class="brand" href="${root}index.html">${esc(cfg.title)}</a>${downloadLink(root)}<input id="q" type="search" placeholder="Filter pages" aria-label="Filter pages"><div id="tree"></div><noscript><a href="${root}index.html">All pages</a></noscript></nav>
<main><article>
<h1>${esc(page.title)}</h1>
${infobox}${bodyHtml}
</article></main>
</div>
<script src="${root}_pub/nav.js"></script>
<script src="${root}_pub/site.js"></script>
</body>
</html>
`;
}

// ----------------------------------------------------------------- build ---

console.log(`Vault:  ${cfg.vault}`);
console.log(`Output: ${cfg.out}`);

if (fs.existsSync(cfg.out)) {
  const entries = fs.readdirSync(cfg.out);
  if (entries.length && !fs.existsSync(path.join(cfg.out, '_pub', 'site.css'))) {
    die(`${cfg.out} already contains files that weren't made by this tool, so I won't delete them.\nSet "out" in publish.config.json to a different folder.`);
  }
  fs.rmSync(cfg.out, { recursive: true, force: true });
}
fs.mkdirSync(cfg.out, { recursive: true });

function write(rel, data) {
  const f = path.join(cfg.out, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
}

const sortPages = (a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' });
pages.sort(sortPages);

// Pages
for (const page of pages) {
  write(page.out, shell(page, pageBody(page), infoboxHtml(page)));
}

// Index page, if the vault has no home page of its own.
if (!homePage) {
  const idx = { rel: 'index.md', out: 'index.html', title: cfg.title, fm: {}, body: '' };
  const byFolder = new Map();
  for (const p of pages) {
    const dir = path.posix.dirname(p.rel) === '.' ? '' : path.posix.dirname(p.rel);
    if (!byFolder.has(dir)) byFolder.set(dir, []);
    byFolder.get(dir).push(p);
  }
  const folders = [...byFolder.keys()].sort((a, b) => a.localeCompare(b));
  const html = folders
    .map((dir) => {
      const lis = byFolder
        .get(dir)
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }))
        .map((p) => `<li><a href="${relUrl('index.html', p.out)}">${esc(p.title)}</a></li>`)
        .join('');
      return `<section class="index-group">${dir ? `<h2>${esc(dir)}</h2>` : ''}<ul>${lis}</ul></section>`;
    })
    .join('\n');
  write('index.html', shell(idx, html, ''));
}

// Navigation data (loaded by every page), kept out of the pages so they stay small.
const navRows = pages
  .map((p) => [p.title, p.out, path.posix.dirname(p.rel) === '.' ? '' : path.posix.dirname(p.rel)])
  .sort((a, b) => (a[2] === '') - (b[2] === '') || a[2].localeCompare(b[2]) || a[0].localeCompare(b[0], undefined, { numeric: true, sensitivity: 'base' }));
write('_pub/nav.js', `window.PUB_NAV=${JSON.stringify(navRows).replace(/</g, '\\u003c')};\n`);
write('_pub/site.css', CSS.trim() + '\n');
write('_pub/site.js', SITE_JS.trim() + '\n');

// 404 + headers
write(
  '404.html',
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${robots}<title>Page not found - ${esc(cfg.title)}</title><link rel="stylesheet" href="/_pub/site.css"></head><body><main><article><h1>Page not found</h1><p>That page doesn't exist or was moved. <a href="/">Go to the home page</a>.</p></article></main></body></html>\n`
);
if (cfg.noindex) write('_headers', '/*\n  X-Robots-Tag: noindex, nofollow\n');

// Files (images etc.)
let assetBytes = 0;
for (const a of assets) {
  const dest = path.join(cfg.out, ...a.rel.split('/'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(cfg.vault, ...a.rel.split('/')), dest);
  assetBytes += fs.statSync(dest).size;
}

// Build the download exclusively from the approved pages and published media.
// Never copy the vault wholesale (hidden metadata may contain private material).
if (cfg.downloadProject) {
  const destination = path.join(cfg.out, ...projectZipPath.split('/'));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicler-player-project-'));
  try {
    const root = path.join(temp, path.basename(cfg.vault) || 'Chronicler Project');
    fs.mkdirSync(root);
    function stagedPath(rel) {
      const dest = path.join(root, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      return dest;
    }
    for (const p of pages) fs.writeFileSync(stagedPath(p.rel), p.safeRaw, 'utf8');
    for (const a of assets) fs.copyFileSync(path.join(cfg.out, ...a.rel.split('/')), stagedPath(a.rel));
    const result = writeProjectZip(root, destination);
    console.log(`Player project download: ${result.entries} entries, ${(result.bytes / 1048576).toFixed(1)} MB`);
  } catch (e) {
    fs.rmSync(temp, { recursive: true, force: true });
    die(`Could not create project ZIP: ${e.message}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log(
  `\nBuilt ${pages.length} pages and ${assets.length} files (${(assetBytes / 1048576).toFixed(1)} MB)` +
    (skippedExcluded || skippedPrivate
      ? `; kept private: ${skippedExcluded} excluded item(s), ${skippedPrivate} page(s) with publish: false`
      : '') +
    '.'
);
if (cfg.spoilers === 'strip') console.log('Spoilers (||text||) are removed from the published HTML pages.');
if (cfg.downloadProject) console.log('Project ZIP contains only published Markdown and media, with spoilers removed regardless of website spoiler mode.');
if (warnings.length) {
  const shown = [...new Set(warnings)];
  console.log(`\n${shown.length} thing(s) to check:`);
  shown.slice(0, 25).forEach((w) => console.log(`  - ${w}`));
  if (shown.length > 25) console.log(`  ... and ${shown.length - 25} more`);
}

if (cfg.buildOnly) {
  console.log(`\nDone. Open ${path.join(cfg.out, 'index.html')} to preview.`);
  process.exit(0);
}

// ---------------------------------------------------------------- deploy ---

function linkedSiteId() {
  try {
    return JSON.parse(fs.readFileSync(path.join(HERE, '.netlify', 'state.json'), 'utf8')).siteId || '';
  } catch {
    return '';
  }
}

const siteId = cfg.siteId || linkedSiteId();
if (!siteId) {
  die(
    `No Netlify site set. Do ONE of these, then run again:
  - put your site's ID or name in "siteId" in publish.config.json
  - or run:  npx netlify-cli link    (in this folder)
  - or create a new site:  npx netlify-cli sites:create`
  );
}

console.log(`\nDeploying to Netlify${cfg.draft ? ' (draft)' : ' (production)'}...\n`);
const nl = ['--yes', 'netlify-cli', 'deploy', '--no-build', '--dir', cfg.out, '--site', siteId];
if (!cfg.draft) nl.push('--prod');

let res;
if (WIN) {
  // npx is a .cmd file on Windows, which needs a shell; quote args that contain spaces.
  const q = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  res = spawnSync(`npx ${nl.map(q).join(' ')}`, { stdio: 'inherit', shell: true, cwd: HERE });
} else {
  res = spawnSync('npx', nl, { stdio: 'inherit', cwd: HERE });
}
if (res.error) die(`Couldn't run npx (${res.error.message}). Is Node.js installed and on your PATH?`);
process.exit(res.status ?? 1);
