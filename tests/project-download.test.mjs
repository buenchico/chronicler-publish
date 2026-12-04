import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Read stored ZIP entries independently of the production writer.
function readZip(file) {
  const zip = fs.readFileSync(file);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const count = zip.readUInt16LE(end + 10);
  let pos = zip.readUInt32LE(end + 16);
  const result = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(pos), 0x02014b50);
    assert.equal(zip.readUInt16LE(pos + 10), 0);
    const size = zip.readUInt32LE(pos + 24);
    const len = zip.readUInt16LE(pos + 28);
    const offset = zip.readUInt32LE(pos + 42);
    const name = zip.toString('utf8', pos + 46, pos + 46 + len);
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const bytes = zip.subarray(start, start + size);
    let crc = 0xffffffff;
    for (const b of bytes) {
      crc ^= b;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    assert.equal((crc ^ 0xffffffff) >>> 0, zip.readUInt32LE(pos + 16));
    result.set(name, bytes);
    pos += 46 + len + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
  }
  assert.equal(pos, end);
  return result;
}

test('filtered project ZIP, links, privacy opt-in and rebuild', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chronicler-publish-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const app = path.join(temp, 'app');
  const vault = path.join(temp, 'My Wörld');
  const out = path.join(temp, 'dist');
  fs.mkdirSync(app);
  // Keep the real dependencies, but isolate the config and source scripts.
  for (const name of ['publish.mjs', 'project-zip.mjs']) fs.copyFileSync(path.join(repo, name), path.join(app, name));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(app, 'node_modules'), 'junction');
  const contents = new Map([
    ['Index.md', Buffer.from('---\ntitle: Home\nsubtitle: "||fm-secret||"\n---\n# Home\n\nNote: ||inline-secret||\n\n||standalone-secret||\n\n||multiline-secret\nsecond-secret-line||\n\n`||code-secret||`\n\n| A | B |\n| --- | --- |\n| a | |\n')],
    ['Nested/Élodie.md', Buffer.from('# Élodie\n')],
    ['Master/Secret.md', Buffer.from('GM only')],
    ['Videos/secret.mp4', Buffer.from('video-secret')],
    ['Nested/master/Secret.md', Buffer.from('nested GM secret')],
    ['Nested/ignore-private.md', Buffer.from('glob-secret')],
    ['Other.MARKDOWN', Buffer.from('---\nPublish: "FALSE"\n---\nOther private note')],
    ['.git/config', Buffer.from('git secret')],
    ['.env', Buffer.from('token=secret')],
    ['Private.md', Buffer.from('---\npublish: false\n---\nPrivate note')],
    ['.chronicler/settings.json', Buffer.from('{"test":true}')],
    ['images/test.png', Buffer.from([0, 1, 255, 42])],
    ['data/extra.bin', Buffer.alloc(1100000, 73)],
  ]);
  for (const [name, bytes] of contents) {
    const f = path.join(vault, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, bytes);
  }
  fs.mkdirSync(path.join(vault, 'Empty folder'));
  function build(enabled, spoilers = 'strip', ok = true) {
    fs.writeFileSync(path.join(app, 'publish.config.json'), JSON.stringify({ vault, out, exclude: ['Master', 'Videos', '**/*-private.md'], spoilers, ...(enabled === undefined ? {} : { downloadProject: enabled }) }));
    const run = spawnSync(process.execPath, [path.join(app, 'publish.mjs'), '--build-only'], { encoding: 'utf8' });
    if (ok) assert.equal(run.status, 0, run.stdout + run.stderr);
    else assert.notEqual(run.status, 0, run.stdout + run.stderr);
  }
  const zipPath = path.join(out, '_pub', 'chronicler-project.zip');
  const home = () => fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  build(undefined);
  assert.equal(fs.existsSync(zipPath), false);
  assert.doesNotMatch(home(), /Download Chronicler Project/);
  build(true);
  assert.match(home(), /href="_pub\/chronicler-project.zip" download=/);
  assert.match(fs.readFileSync(path.join(out, 'Nested', 'Élodie.html'), 'utf8'), /href="\.\.\/_pub\/chronicler-project.zip" download=/);
  assert.doesNotMatch(home(), /inline-secret|standalone-secret|multiline-secret|second-secret-line|code-secret|fm-secret/);
  assert.equal(fs.existsSync(path.join(out, 'Master', 'Secret.html')), false);
  assert.equal(fs.existsSync(path.join(out, 'Private.html')), false);
  const entries = readZip(zipPath);
  for (const name of ['Nested/Élodie.md', 'images/test.png']) assert.deepEqual(entries.get(`My Wörld/${name}`), contents.get(name));
  const safe = entries.get('My Wörld/Index.md').toString();
  assert.match(safe, /REDACTED/);
  assert.match(safe, /\| a \| \|/);
  assert.doesNotMatch(safe, /secret/);
  assert.deepEqual([...entries.keys()].filter(n => !n.endsWith('/')).sort(), ['My Wörld/Index.md', 'My Wörld/Nested/Élodie.md', 'My Wörld/images/test.png'].sort());
  build(true, 'click');
  assert.equal(readZip(zipPath).get('My Wörld/Index.md').toString(), safe);
  fs.writeFileSync(path.join(vault, 'Index.md'), '||unclosed-secret');
  build(true, 'strip', false);
  fs.writeFileSync(path.join(vault, 'Index.md'), '---\npublish: false\ninvalid: [\n---\nsecret');
  build(true, 'strip', false);
  fs.writeFileSync(path.join(vault, 'Index.md'), '| A || B |');
  build(true, 'strip', false);
  fs.writeFileSync(path.join(vault, 'Index.md'), 'Updated!');
  build(true);
  assert.equal(readZip(zipPath).get('My Wörld/Index.md').toString(), 'Updated!');
  build(false);
  assert.equal(fs.existsSync(zipPath), false);
  assert.doesNotMatch(home(), /Download Chronicler Project/);
});
