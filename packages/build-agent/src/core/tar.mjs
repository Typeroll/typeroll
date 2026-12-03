import fs from 'node:fs/promises';
import path from 'node:path';

const field = (text, length) => Buffer.from(String(text).padEnd(length, '\0').slice(0, length), 'latin1');
const octal = (value, length) => field(value.toString(8).padStart(length - 1, '0'), length);

function header(name, size) {
  if (Buffer.byteLength(name) > 100 || !/^[\w.@+-]+(?:\/[\w.@+-]+)*$/.test(name)) throw Error(`Unexpected file in the build context: ${name}`);
  const block = Buffer.concat([field(name, 100), octal(0o644, 8), octal(0, 8), octal(0, 8), octal(size, 12), octal(0, 12), field(' '.repeat(8), 8), field('0', 1), field('', 100), field('ustar', 6), field('00', 2), field('', 247)]);
  octal(block.reduce((sum, byte) => sum + byte, 0), 7).copy(block, 148);
  block[155] = 0x20;
  return block;
}

/** The regular files of a directory, relative and sorted; anything else is refused. */
async function files(dir, prefix = '') {
  const found = [];
  for (const entry of await fs.readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await files(dir, name));
    else if (entry.isFile()) found.push(name);
    else throw Error(`Unexpected entry in the build context: ${name}`);
  }
  return found.sort();
}

/**
 * The image context as an uncompressed tar archive for `docker build -`.
 * The same files always give the same bytes (no times, owners or modes).
 */
export async function contextArchive(dir) {
  const blocks = [];
  for (const name of await files(dir)) {
    const content = await fs.readFile(path.join(dir, name));
    blocks.push(header(name, content.length), content, Buffer.alloc((512 - content.length % 512) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
