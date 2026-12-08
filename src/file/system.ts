import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CueError } from './octets.js';

export async function readAtMost(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile()) {
      throw new CueError('invalid', 'path must identify a regular file');
    }
    if (before.size > limit) {
      throw new CueError('limit', 'file exceeds permitted size');
    }
    const bytes = Buffer.alloc(before.size);
    let position = 0;
    while (position < bytes.length) {
      const data = await file.read(bytes, position, bytes.length - position, position);
      if (!data.bytesRead) {
        throw new CueError('conflict', 'file shrank while being read');
      }
      position += data.bytesRead;
    }
    const extra = Buffer.alloc(1);
    const tail = await file.read(extra, 0, 1, position);
    const after = await file.stat();
    if (tail.bytesRead || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new CueError('conflict', 'file changed while being read');
    }
    return bytes;
  } finally {
    await file.close();
  }
}

export function decodeJson(data: Buffer): unknown {
  try {
    const decoder = new TextDecoder('utf8',{ fatal:true });
    return JSON.parse(decoder.decode(data));
  } catch {
    throw new CueError('invalid', 'invalid UTF-8 JSON');
  }
}

export async function writeReport(path: string, output: string | Buffer): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(8).toString('hex')}.tmp`);
  const staged = await open(temp, 'wx', 0o600);
  try {
    try {
      await staged.writeFile(output, 'utf8');
      await staged.sync();
    } finally {
      await staged.close();
    }
    await rename(temp,path);
    const directory = await open(dirname(path), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await unlink(temp).catch((cleanup: NodeJS.ErrnoException) => {
      if (cleanup.code !== 'ENOENT') {
        throw new AggregateError([error,cleanup], 'report write and cleanup failed');
      }
    });
    throw error;
  }
}
