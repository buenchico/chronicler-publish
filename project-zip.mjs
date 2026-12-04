// Dependency-free, cross-platform ZIP writer (stored entries, UTF-8 names).
// Stream file contents in bounded chunks; fail rather than silently omit data.
import fs from 'node:fs';
import path from 'node:path';

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n & 1) ? (0xedb88320 ^ (n >>> 1)) : n >>> 1;
  return n >>> 0;
});

function crcUpdate(crc, bytes) {
  for (const b of bytes) crc = (crcTable[(crc ^ b) & 255] ^ (crc >>> 8)) >>> 0;
  return crc;
}

function dosDateTime(date) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
  };
}

/** Archive the caller-provided, already filtered staging directory. */
export function writeProjectZip(vault, destination) {
  const root = path.basename(path.resolve(vault)) || 'Chronicler Project';
  const temp = `${destination}.tmp`;
  const entries = [];
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  let fd;
  let created = false;
  function write(bytes, at = position) {
    if (at + bytes.length >= MAX32) throw new Error('Project exceeds the classic ZIP 4 GiB limit.');
    let n = 0;
    while (n < bytes.length) {
      const written = fs.writeSync(fd, bytes, n, bytes.length - n, at + n);
      if (!written) throw new Error('Could not write ZIP data.');
      n += written;
    }
    if (at === position) position += bytes.length;
  }
  function add(full, name) {
    if (name.split('/').some((part) => part.includes('\\') || part.includes(':'))) {
      throw new Error(`Non-portable ZIP entry name: ${name}`);
    }
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) throw new Error(`Cannot archive a symbolic link or junction: ${name}`);
    const directory = st.isDirectory();
    if (!directory && !st.isFile()) throw new Error(`Unsupported file in project: ${name}`);
    if (entries.length >= MAX16 - 1) throw new Error('Project exceeds the classic ZIP entry limit.');
    const filename = Buffer.from(name + (directory ? '/' : ''), 'utf8');
    if (filename.length > MAX16 || st.size >= MAX32) throw new Error(`ZIP entry too large: ${name}`);
    const { date, time } = dosDateTime(st.mtime);
    const offset = position;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8; method 0 (stored)
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt16LE(filename.length, 26);
    write(header);
    write(filename);
    let crc = 0xffffffff, size = 0;
    if (!directory) {
      const input = fs.openSync(full, 'r');
      try {
        let n;
        while ((n = fs.readSync(input, chunk, 0, chunk.length, null)) > 0) {
          const bytes = chunk.subarray(0, n);
          crc = crcUpdate(crc, bytes);
          size += n;
          write(bytes);
        }
        if (size !== st.size || fs.fstatSync(input).mtimeMs !== st.mtimeMs) {
          throw new Error(`Project changed while archiving: ${name}. Close the editor and rebuild.`);
        }
      } finally { fs.closeSync(input); }
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(size, 18);
    header.writeUInt32LE(size, 22);
    write(header, offset);
    entries.push({ filename, time, date, crc, size, offset, directory });
    if (directory) {
      for (const child of fs.readdirSync(full).sort()) add(path.join(full, child), `${name}/${child}`);
    }
  }
  try {
    fd = fs.openSync(temp, 'wx');
    created = true;
    add(vault, root);
    const centralOffset = position;
    for (const e of entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4); // MS-DOS creator, portable directory attributes
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.size, 20);
      h.writeUInt32LE(e.size, 24);
      h.writeUInt16LE(e.filename.length, 28);
      h.writeUInt32LE(e.directory ? 0x10 : 0x20, 38);
      h.writeUInt32LE(e.offset, 42);
      write(h);
      write(e.filename);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(position - centralOffset, 12);
    end.writeUInt32LE(centralOffset, 16);
    write(end);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, destination);
    created = false;
    return { bytes: position, entries: entries.length };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (created) fs.rmSync(temp, { force: true });
  }
}
