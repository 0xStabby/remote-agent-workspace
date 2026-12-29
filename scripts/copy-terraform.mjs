// Ship the same pinned modules with compiled manager commands.
import { copyFileSync, mkdirSync } from 'node:fs';
for (const provider of ['proxmox', 'vultr', 'hcloud', 'digitalocean', 'aws']) {
  const dir = 'infrastructure/providers/' + provider + '/terraform';
  mkdirSync('dist/' + dir, { recursive: true });
  for (const file of ['main.tf', '.terraform.lock.hcl'])
    copyFileSync(dir + '/' + file, 'dist/' + dir + '/' + file);
}
