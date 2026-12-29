import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { inventoryHost, sameHost } from '../../server/host-discovery.js';
import { intentPath, powerPath, powerState } from '../../server/power.js';
import { atomic, readRegular } from './storage.js';
import type { Account, Entry } from './operations.js';
import type { Prompt } from './power.js';

// Runs under the same manager lock as registration and power review.
export async function reviewAccess(
  account: Account,
  dir: string,
  entry: Entry,
  confirm: Prompt,
  expiresAt?: number,
) {
  const { id, name } = entry.request;
  const status = join(account.queue, 'status'),
    path = join(status, 'cloud-hosts.json');
  const pin = join(status, id + '.known_hosts');
  const file = join(dir, 'power.json'),
    published = powerPath(account.queue, id);
  function inspect() {
    const hosts = z
      .array(inventoryHost.strict())
      .max(500)
      .parse(JSON.parse(readRegular(path, false, 1024 * 1024).toString()));
    const host = hosts.find((h) => h.id === name);
    if (
      !host ||
      host.name !== name ||
      !host.pinOnly ||
      host.knownHosts !== pin ||
      host.vmid !== entry.inventory?.vmid ||
      hosts.filter((h) => sameHost(h, host) || h.knownHosts === pin).length !== 1
    )
      throw Error('Managed inventory identity mismatch');
    const identity = readRegular(join(dir, 'known_hosts'), true);
    if (
      !identity.equals(readRegular(pin)) ||
      !identity.toString().startsWith(host.target.split('@')[1] + ' ssh-ed25519 ')
    )
      throw Error('Guest pin mismatch');
    if (existsSync(file)) {
      const view = powerState.parse(JSON.parse(readRegular(file, true).toString()).view);
      if (
        view.id !== id ||
        view.name !== name ||
        view.instance !== account.instance ||
        view.provider !== account.provider ||
        view.phase === 'check' ||
        view.phase === 'scheduled' ||
        existsSync(intentPath(account.queue, view))
      )
        throw Error('Resolve outstanding power operations first');
      if (
        existsSync(published) &&
        !isDeepStrictEqual(view, JSON.parse(readRegular(published).toString()))
      )
        throw Error('Inconsistent power status');
    } else if (existsSync(published)) throw Error('Missing private power record');
    return { hosts, host, identity };
  }
  const before = inspect();
  if (expiresAt !== undefined) {
    if (before.host.disconnected || before.host.expiresAt || entry.expiresAt)
      throw Error('Disconnect and verify the guest again before renewing access');
    const when = new Date(expiresAt).toISOString();
    await confirm(
      'End RAW access to ' +
        before.host.target +
        ' at ' +
        when +
        ' on inventory refresh. The guest and background jobs can continue running and billing. Review scheduled shutdown separately.',
      ['lease', account.instance, name, id, when].join(' '),
    );
    const current = inspect();
    if (!isDeepStrictEqual(current, before) || Date.now() >= expiresAt)
      throw Error('Inventory changed or lease expired');
    current.host.expiresAt = expiresAt;
    atomic(path, JSON.stringify(current.hosts), 0o640);
    return;
  }
  await confirm(
    'Disconnect ' +
      before.host.target +
      ' from RAW and detach terminals. The VM and its data remain. Billing may continue.',
    'disconnect ' + account.instance + ' ' + name + ' ' + id,
  );
  const current = inspect();
  if (!isDeepStrictEqual(current, before)) throw Error('Inventory changed during review');
  // Retire the old revision even if a browser raced the disconnect.
  if (existsSync(published)) unlinkSync(published);
  if (existsSync(file)) unlinkSync(file);
  delete current.host.expiresAt;
  current.host.disconnected = true;
  atomic(path, JSON.stringify(current.hosts), 0o640);
}
