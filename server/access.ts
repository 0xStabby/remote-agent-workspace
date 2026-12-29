import { execFileSync, spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { join } from 'node:path';
import type { Config } from './config.js';

export function privateAddresses() {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal && privateIPv4(i.address))
    .map((i) => i.address);
}
export function privateIPv4(address: string) {
  return (
    isIP(address) === 4 &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(
      address,
    )
  );
}
export function hostname(input: string) {
  const host = input.trim().toLowerCase().replace(/\.$/, '');
  if (
    host.length > 253 ||
    !host.includes('.') ||
    isIP(host) ||
    !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    !/[a-z]/.test(host.split('.').at(-1)!)
  )
    throw Error('Enter a DNS name such as workspace.example.org, without a scheme, port or path.');
  return host;
}
function status(...args: string[]) {
  try {
    return JSON.parse(
      execFileSync('tailscale', [...args, '--json'], {
        encoding: 'utf8',
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    throw Error('Cannot read Tailscale status. Check the CLI, login and operator permissions.');
  }
}
export function tailnet() {
  const info = status('status');
  if (info?.BackendState !== 'Running')
    throw Error('Connect this machine to Tailscale or Headscale first.');
  const address = info.Self?.TailscaleIPs?.find((ip: string) => privateIPv4(ip));
  if (!address) throw Error('No private VPN IPv4 address found.');
  const name = info.Self?.DNSName;
  return { address, host: name ? hostname(name) : address };
}
export function checkServe() {
  const current = status('serve', 'status');
  if (current && Object.keys(current).length)
    throw Error(
      'Existing Serve or Funnel settings found. Use your existing proxy or select a separate machine. No settings were changed.',
    );
}
export function caddyfile(origin: string, address: string, port: number) {
  const url = new URL(origin);
  if (
    !privateIPv4(address) ||
    url.protocol !== 'https:' ||
    !url.port ||
    Number(url.port) < 1024 ||
    origin !== url.origin
  )
    throw Error('Invalid private HTTPS configuration.');
  const host = url.hostname === address ? address : hostname(url.hostname);
  return `{
 admin off
 persist_config off
 auto_https disable_redirects
 skip_install_trust
 servers {
  protocols h1 h2
 }
}
https://${host}:${url.port} {
 bind ${address}
 tls internal
 reverse_proxy 127.0.0.1:${port}
}
`;
}
export function checkCaddy() {
  try {
    execFileSync('caddy', ['version'], { stdio: 'ignore', timeout: 5000 });
  } catch {
    throw Error('Install Caddy 2 for private HTTPS or choose an existing reverse proxy.');
  }
}
export function startAccess(config: Config) {
  const mode = config.access;
  if (!mode) return;
  if (mode.type === 'serve') {
    const { host } = tailnet();
    if (!host.endsWith('.ts.net') || config.origin !== 'https://' + host)
      throw Error('The Tailscale name changed. Run bash setup --configure.');
    checkServe();
    return spawn('tailscale', ['serve', '--https=443', 'http://127.0.0.1:' + config.port], {
      stdio: 'inherit',
    });
  }
  if (!privateAddresses().includes(mode.address))
    throw Error(
      'The configured private address is unavailable. Check the network or run bash setup --configure.',
    );
  const contents = caddyfile(config.origin, mode.address, config.port);
  checkCaddy();
  const data = join(config.dataDir, 'proxy-data');
  const child = spawn('caddy', ['run', '--config', '-', '--adapter', 'caddyfile'], {
    env: {
      ...process.env,
      XDG_DATA_HOME: data,
      XDG_CONFIG_HOME: join(config.dataDir, 'proxy-config'),
    },
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  child.stdin.on('error', () => {});
  child.stdin.end(contents);
  console.log(
    'Trust the workspace CA on your devices after verifying its fingerprint. Public certificate:',
    join(data, 'caddy/pki/authorities/local/root.crt'),
  );
  return child;
}
