import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

// Source archives and production installs need no Git configuration.
if (existsSync('.git') && process.env.NODE_ENV !== 'production' && !process.env.CI) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const path = spawnSync('git', ['config', '--get', 'core.hooksPath'], { encoding: 'utf8' });
  const managed = path.stdout?.trim() === '.githooks';
  if (
    !managed &&
    (path.status !== 1 || existsSync(git('rev-parse', '--git-path', 'hooks/pre-commit')))
  ) {
    console.warn(
      'Keeping existing Git hooks. Call .githooks/pre-commit from your pre-commit hook to run RAW checks.',
    );
  } else {
    git('config', '--local', 'raw.nodeBin', dirname(process.execPath));
    if (!managed) git('config', '--local', 'core.hooksPath', '.githooks');
  }
}
