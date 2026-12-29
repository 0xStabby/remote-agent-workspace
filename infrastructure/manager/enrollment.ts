import { acpPaths, loginChecks } from '../bootstrap/acp.js';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { harnesses } from '../../server/adapters/index.js';
import { hostSchema } from '../../server/config.js';
import { inventoryHost, sameHost } from '../../server/host-discovery.js';
import { sshArgs, type Host } from '../../server/rpc.js';
import type { enrollmentSteps } from '../../src/lib/machines.js';
import { requirements } from '../bootstrap/isolation.js';
import { environment } from '../bootstrap/guest.js';
import type { Configuration } from '../providers/index.js';
import { atomic, optional, readRegular } from './storage.js';

// This proof must come from a trusted console or a separately authenticated channel.
const proof = z
  .object({
    address: z.ipv4(),
    key: z.string().regex(/^ssh-ed25519 [A-Za-z0-9+/]{68}(?: [^\r\n]+)?$/),
  })
  .strict();
export type Enrollment = {
  id: string;
  name: string;
  inventory: { address?: string; vmid?: number };
};
export type Report = (typeof enrollmentSteps)[number];
type Progress = (step: Report) => void;
function ssh(host: Host, command: string) {
  const result = spawnSync('ssh', [...sshArgs(host), command], {
    timeout: 30000,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  return result.status;
}
async function probe(host: Host) {
  const connection = harnesses.get(host.harness).create(host);
  try {
    await connection.connect();
  } finally {
    connection.close();
  }
}
function immutable(path: string, data: string, mode: number) {
  const old = optional(path);
  if (old && old.toString() !== data) throw new Error('Pinned SSH identity changed');
  if (!old) atomic(path, data, mode);
}
export async function enroll(
  config: Configuration,
  dir: string,
  job: Enrollment,
  proofFile: string,
  progress: Progress,
  transport = { ssh, probe },
) {
  if (!config.registration) throw new Error('Configure distinct manager and workspace identities');
  const settings = environment.parse(config.environment ?? {});
  const { managerIdentity, workspaceIdentity } = config.registration;
  const { id, name, inventory } = job;
  const status = join(config.queue, 'status');
  const listPath = join(status, 'cloud-hosts.json');
  const { address, key } = proof.parse(JSON.parse(readRegular(proofFile, true).toString()));
  const publicKey = key.split(' ').slice(0, 2).join(' ');
  if (spawnSync('ssh-keygen', ['-lf', '-'], { input: publicKey + '\n' }).status !== 0)
    throw new Error('Invalid host key');
  if (settings.network.type === 'ssh' && inventory.address && inventory.address !== address)
    throw new Error('Address differs from Terraform output');
  const pin = address + ' ' + publicKey + '\n';
  const knownHosts = join(status, id + '.known_hosts');
  const privatePin = join(dir, 'known_hosts');
  const acp = settings.harness && settings.harness !== 'codex' ? settings.harness : undefined;
  const home = '/home/' + config.user;
  const host = hostSchema.parse({
    id: name,
    name,
    target: config.user + '@' + address,
    ...(inventory.vmid ? { vmid: inventory.vmid } : {}),
    harness: acp ?? 'codex',
    roots: [home + '/Repos'],
    identity: workspaceIdentity,
    knownHosts,
    pinOnly: true,
    guestProfile: settings.profile,
    ...(acp
      ? { acp: home + acpPaths[acp] }
      : {
          agentAccess: settings.allowFullAccess ? 'allow-full' : 'workspace',
          codex: home + '/.local/bin/codex',
          socket: home + '/.codex/app-server-control/app-server-control.sock',
        }),
  });
  const inventoryList = z
    .array(inventoryHost.strict())
    .max(500)
    .parse(JSON.parse(optional(listPath)?.toString() ?? '[]'));
  const existing = inventoryList.find((h) => sameHost(h, host));
  if (
    inventoryList.filter((h) => sameHost(h, host)).length > 1 ||
    (existing && !isDeepStrictEqual(hostSchema.parse(existing), host))
  )
    throw new Error('Inventory conflict');
  if (!existing && inventoryList.length >= 500) throw new Error('Inventory full');
  progress('identity');
  immutable(privatePin, pin, 0o600);
  const verifier = { ...host, identity: managerIdentity, knownHosts: privatePin };
  if (
    transport.ssh(
      verifier,
      'test "$(cat /etc/raw-request)" = ' + id + ' && test "$(hostname -s)" = ' + name,
    ) !== 0
  )
    throw new Error('Check the pinned SSH key and guest identity');
  progress('network');
  if (settings.network.type !== 'ssh') {
    const control =
      settings.network.type === 'headscale'
        ? new URL(settings.network.server).origin
        : 'https://controlplane.tailscale.com';
    const check = `test "$(cat /etc/raw-network)" = '${control}' && tailscale status --json | python3 -c 'import json,sys; s=json.load(sys.stdin);sys.exit(0 if s["BackendState"]=="Running" and "${address}" in s["TailscaleIPs"] else 1)'`;
    if (transport.ssh(verifier, check) !== 0) throw new Error('Network enrollment incomplete');
  }
  progress('bootstrap');
  if (
    transport.ssh(
      verifier,
      'test -f /etc/raw-bootstrap-complete && test -x "$HOME' +
        (acp ? acpPaths[acp] : '/.local/bin/codex') +
        '" && test -d "$HOME/Repos"',
    ) !== 0
  )
    throw new Error('Guest setup incomplete');
  const policy = settings.profile + ' ' + (acp ? 'manual' : host.agentAccess);
  const checks = [`test "$(cat /etc/raw-policy)" = '${policy}'`];
  if (!acp && !settings.allowFullAccess)
    checks.push(`test "$(cat /etc/codex/requirements.toml)" = '${requirements.trim()}'`);
  if (transport.ssh(verifier, checks.join(' && ')) !== 0)
    throw new Error('Guest access policy differs from the approved profile');
  if (
    settings.profile === 'dedicated' &&
    transport.ssh(verifier, 'sudo -n /usr/local/sbin/raw-isolation check') !== 0
  )
    throw new Error('Dedicated guest isolation check failed');
  progress('login');
  const login = transport.ssh(
    verifier,
    acp ? loginChecks[acp] : '"$HOME/.local/bin/codex" login status',
  );
  if (login === 1) return 'sign-in';
  if (login !== 0) throw new Error('Unable to verify agent login');
  if (!acp) {
    progress('socket');
    // An existing agent socket belongs to the current user session. Never restart it.
    if (
      transport.ssh(
        verifier,
        'test -S "$HOME/.codex/app-server-control/app-server-control.sock" || (systemctl --user enable --now raw-codex.service && for n in $(seq 1 15); do test -S "$HOME/.codex/app-server-control/app-server-control.sock" && exit 0; sleep 1; done; exit 1)',
      ) !== 0
    )
      throw new Error('Agent socket unavailable');
  }
  progress('connection');
  await transport.probe(verifier);
  immutable(knownHosts, pin, 0o640);
  if (!existing || existing.disconnected)
    atomic(
      listPath,
      JSON.stringify(
        existing ? inventoryList.map((h) => (h === existing ? host : h)) : [...inventoryList, host],
      ),
      0o640,
    );
  progress('registered');
  return 'ready';
}
