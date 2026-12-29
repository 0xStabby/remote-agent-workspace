import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { sshArgs, quote, type Host } from './rpc.js';
const helper = readFileSync(new URL('./remote.py', import.meta.url), 'utf8');
const repository = readFileSync(new URL('./repository.py', import.meta.url), 'utf8');
export async function downloadArtifact(
  host: Host,
  path: string,
  signal: AbortSignal,
  range?: string[],
) {
  const ssh = spawn('ssh', [...sshArgs(host), `python3 -c ${quote(helper)}`], { signal });
  ssh.stderr.resume();
  ssh.stdin.on('error', () => {});
  const exited = new Promise<number | null>((resolve) => {
    ssh.once('error', () => resolve(null));
    ssh.once('close', resolve);
  });
  ssh.stdin.end(
    JSON.stringify({ op: 'artifactDownload', root: '/', allowedRoots: ['/'], path, range }),
  );
  const chunks = ssh.stdout[Symbol.asyncIterator]();
  try {
    let header = Buffer.alloc(0);
    const headerSize = 60; // Three fixed-width decimal fields before the raw bytes.
    while (header.length < headerSize) {
      const next = await chunks.next();
      if (next.done) throw new Error('Could not open file for download');
      header = Buffer.concat([header, next.value]);
    }
    const field = (offset: number) => {
      const value = header.subarray(offset, offset + 20).toString('ascii');
      if (!/^\d{20}$/.test(value)) throw new Error('Invalid file download response');
      return BigInt(value);
    };
    async function* body() {
      try {
        if (header.length > headerSize) yield header.subarray(headerSize);
        for (let next = await chunks.next(); !next.done; next = await chunks.next())
          yield next.value;
        if ((await exited) !== 0) throw new Error('File download interrupted');
      } finally {
        ssh.kill();
      }
    }
    return { size: field(0), start: field(20), length: field(40), body: body() };
  } catch (error) {
    ssh.kill();
    throw error;
  }
}
export function remote(host: Host, root: string, input: Record<string, unknown>): Promise<any> {
  if (!host.roots.some((r) => root === r || root.startsWith(r + '/')))
    return Promise.reject(new Error('Project outside configured roots'));
  return new Promise((resolve, reject) => {
    const script = input.op === 'repository' ? repository : helper;
    const p = spawn('ssh', [...sshArgs(host), `python3 -c ${quote(script)}`]);
    const outputLimit =
      input.op === 'resources'
        ? 4096
        : ['artifactRead', 'artifactPage', 'imageRead'].includes(String(input.op))
          ? 44 * 1024 * 1024
          : 8 * 1024 * 1024;
    let output = '';
    let oversized = false;
    const timer = setTimeout(
      () => {
        p.kill();
        reject(new Error('Remote operation timed out; refresh before retrying'));
      },
      input.op === 'resources'
        ? 12000
        : input.op === 'acpUpdate'
          ? 900000
          : input.op === 'codexUpdate'
            ? 240000
            : 100000,
    );
    p.stdout.on('data', (b) => {
      output += b;
      if (output.length > outputLimit) {
        oversized = true;
        p.kill();
      }
    });
    p.stderr.resume();
    p.on('error', () => {
      clearTimeout(timer);
      reject(new Error('SSH unavailable'));
    });
    p.on('close', () => {
      clearTimeout(timer);
      try {
        if (oversized) throw new Error('Remote output too large');
        const data = JSON.parse(output);
        if (data.error) throw new Error(data.error);
        resolve(data);
      } catch (e) {
        reject(e instanceof SyntaxError ? new Error('Remote operation unavailable') : e);
      }
    });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ ...input, root, allowedRoots: host.roots }));
  });
}
