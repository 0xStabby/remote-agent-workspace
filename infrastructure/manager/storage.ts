import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  realpathSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';

export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  requireDirectory(path, 0o077);
  return path;
}
export function requireDirectory(path: string, forbidden: number) {
  const stats = lstatSync(path);
  if (
    !stats.isDirectory() ||
    realpathSync(path) !== resolve(path) ||
    stats.uid !== process.getuid?.() ||
    stats.mode & forbidden
  )
    throw new Error('Unsafe directory ownership or permissions');
}
export function readRegular(path: string, secret = false, max = 65536) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      st.size > max ||
      (secret && (st.uid !== process.getuid?.() || st.mode & 0o077))
    )
      throw new Error('Unsafe file');
    const data = Buffer.alloc(st.size + 1);
    const count = readSync(fd, data, 0, data.length, 0);
    if (count !== st.size) throw new Error('File changed while reading');
    return data.subarray(0, count);
  } finally {
    closeSync(fd);
  }
}
export function atomic(path: string, bytes: string | Buffer, mode = 0o600) {
  const tmp = join(dirname(path), '.' + randomUUID() + '.tmp');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fchmodSync(fd, mode);
    fsyncSync(fd);
    renameSync(tmp, path);
    const parent = openSync(dirname(path), 'r');
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
  } finally {
    closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
}
export function optional(path: string) {
  try {
    return readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}
// Linux flock is attached to the shared open file description. Process exit releases it.
export async function locked<T>(directory: string, operation: () => Promise<T>) {
  const fd = openSync(
    join(directory, 'manager.lock'),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const lock = spawnSync('/usr/bin/flock', ['-n', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
    });
    if (lock.status !== 0) throw new Error('Manager busy or flock unavailable');
    return await operation();
  } finally {
    closeSync(fd);
  }
}
