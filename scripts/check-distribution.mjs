// Inspect the exact index that would become a source snapshot, including new files.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });
const paths = git('ls-files', '-z').toString().split('\0').filter(Boolean);
if (!paths.length) throw new Error('Run from the root of a staged or committed Git checkout');
const failures = [];
const forbidden =
  /(^|\/)(?:\.env(?:\..*)?|config\.local\.json|node_modules|dist|test-results|setup-token|\.data|id_(?:ed25519|rsa)|\.ssh|known_hosts|.*\.(?:sqlite.*|pem|key|crt|log))($|\/)/i;
for (const path of paths) {
  if (
    forbidden.test(path) ||
    (path.startsWith('plugins/') && !['plugins/client.ts', 'plugins/server.ts'].includes(path))
  )
    failures.push(path);
}
for (const [name, pattern] of [
  ['private key', 'BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----'],
  [
    'credential',
    '(gh[pousr]_[A-Za-z0-9]{32,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16}|sk-[a-zA-Z0-9_-]{36,})',
  ],
  ['local domain', 'https?://[[:alnum:]._-]+[.]local([/:]|$)'],
]) {
  try {
    const matches = git('grep', '--cached', '-IlE', pattern, '--', '.')
      .toString()
      .trim()
      .split('\n');
    failures.push(...matches.map((file) => name + ' in ' + file));
  } catch (error) {
    if (error.status !== 1) throw error;
  }
}
for (const side of ['client', 'server']) {
  const path = 'plugins/' + side + '.ts';
  const staged = git('show', ':' + path).toString();
  if (
    !/^export const site:(ClientSite|ServerSite)=\{\};$/m.test(staged) ||
    !/installed:[^\n]*=\[\s*\];/.test(staged) ||
    readFileSync(path, 'utf8') !== staged
  )
    failures.push(path);
}
if (failures.length)
  throw new Error('Review distribution files before sharing\n' + failures.join('\n'));
console.log('Checked ' + paths.length + ' tracked paths and both empty plugin registries.');
