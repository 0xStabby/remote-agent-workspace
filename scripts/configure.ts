import {
  existsSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { configSchema } from '../server/config.js';
import {
  privateAddresses,
  tailnet,
  hostname,
  checkServe,
  checkCaddy,
  caddyfile,
} from '../server/access.js';

async function configure() {
  const file = process.env.WORKSPACE_CONFIG || 'config.local.json';
  const exists = existsSync(file);
  if (!exists && process.env.WORKSPACE_CONFIG)
    throw Error('WORKSPACE_CONFIG must name an existing file.');
  const args = process.argv.slice(2);
  const edit = args[0] === '--configure';
  if (edit) args.shift();
  if (exists && !edit) {
    if (args.length)
      throw Error(
        'Existing configuration preserved. Add --configure before the access option to change it.',
      );
    return;
  }
  if (exists && (!lstatSync(file).isFile() || lstatSync(file).uid !== process.getuid?.()))
    throw Error('Only regular configuration files owned by this user can be reconfigured.');
  const raw = JSON.parse(readFileSync(exists ? file : 'ops/config.example.json', 'utf8'));
  const current = configSchema.parse(raw);
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  if (edit && !tty && !args.length)
    throw Error('Use --configure with an explicit access choice in noninteractive mode.');
  const rl = tty ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    const ask = async (prompt: string, fallback = '') => {
      if (!rl) throw Error('Missing setup option. See bash setup --help.');
      return (await rl.question(prompt)).trim() || fallback;
    };
    let mode = args.shift();
    if (!mode && rl) {
      console.log(
        '\nWhere will you use Remote Agent Workspace?\n  1  This computer only (default)\n  2  Private network via Tailscale or Headscale\n  3  Custom domain with HTTPS',
      );
      mode = await ask('Choose 1, 2 or 3 [1] ', '1');
    }
    delete raw.access;
    if (!mode || mode === '1' || mode === '--local') {
      raw.origin = 'http://127.0.0.1:' + current.port;
    } else if (mode === '2' || mode === '--private') {
      const { host, address } = tailnet();
      if (host.endsWith('.ts.net')) {
        checkServe();
        raw.origin = 'https://' + host;
        raw.access = { type: 'serve' };
        console.log(
          'Tailscale Serve will use the private network only. HTTPS must be enabled for this tailnet.',
        );
      } else {
        raw.origin = 'https://' + host + ':8443';
        raw.access = { type: 'caddy', address };
      }
    } else if (mode === '3' || mode === '--domain') {
      const supplied = args.shift();
      const host = hostname(
        supplied ?? (await ask('Domain name (for example workspace.example.org) ')),
      );
      raw.origin = 'https://' + host;
      const privateIPs = privateAddresses();
      let address = args.shift();
      if (!supplied && privateIPs.length) {
        console.log(
          '  1  I already have an HTTPS reverse proxy\n  2  Run Caddy on a private address using its own certificate authority',
        );
        const choice = await ask('Choose 1 or 2 [1] ', '1');
        if (choice === '2')
          address = await ask(
            'Private IPv4 address (' + privateIPs.join(', ') + ') [' + privateIPs[0] + '] ',
            privateIPs[0],
          );
        else if (choice !== '1') throw Error('Invalid proxy selection.');
      }
      if (address) {
        if (!privateIPs.includes(address))
          throw Error('Select a private IPv4 address on this machine.');
        raw.origin += ':8443';
        raw.access = { type: 'caddy', address };
        console.log('Point private DNS for ' + host + ' at ' + address + '.');
      } else {
        console.log(
          'Configure your existing private HTTPS proxy for ' +
            host +
            ' to forward HTTP and WebSockets to 127.0.0.1:' +
            current.port +
            '.',
        );
      }
    } else throw Error('Unknown access option. See bash setup --help.');
    if (args.length) throw Error('Unexpected arguments. See bash setup --help.');
    if (raw.access?.type === 'caddy') {
      checkCaddy();
      caddyfile(raw.origin, raw.access.address, current.port);
      console.log(
        'Caddy will listen on ' +
          raw.access.address +
          ':8443. Trust its root certificate on each device.',
      );
    }
    configSchema.parse(raw);
    if (exists && current.origin !== raw.origin)
      console.log(
        'Changing the URL requires signing in again. Passkeys can be tied to the previous hostname.',
      );
    const contents = JSON.stringify(raw, null, 2) + '\n';
    if (!exists) writeFileSync(file, contents, { flag: 'wx', mode: 0o600 });
    else {
      const tmp = file + '.' + randomUUID() + '.tmp';
      writeFileSync(tmp, contents, { flag: 'wx', mode: 0o600 });
      try {
        renameSync(tmp, file);
      } catch (error) {
        unlinkSync(tmp);
        throw error;
      }
    }
    console.log('Saved ' + resolve(file));
  } finally {
    rl?.close();
  }
}
try {
  await configure();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
