import { claudeInstall, hermesInstall } from './acp.js';
import { firewall, guard, guardUnit, dependency, requirements } from './isolation.js';
import { z } from 'zod';

export const sshKey = z.string().regex(/^ssh-(ed25519|rsa) [a-zA-Z0-9+/]+=*( [^\r\n]+)?$/);
const path = z.string().regex(/^\/[A-Za-z0-9_.\/-]+$/);
export const registration = z
  .object({
    managerIdentity: path,
    workspaceIdentity: path,
    workspacePublicKey: sshKey,
  })
  .strict()
  .refine(
    (r) => r.managerIdentity !== r.workspaceIdentity,
    'Use separate manager and workspace identities',
  );
const general = ['build-essential', 'python3-venv', 'jq', 'tmux', 'ripgrep', 'unzip'];
const browser = [
  'libnss3',
  'libgbm1',
  'libasound2',
  'libatk-bridge2.0-0',
  'libgtk-3-0',
  'libxss1',
  'fonts-liberation',
];
export const templates = {
  minimal: [],
  general,
  web: [...general, 'nodejs', 'npm', ...browser],
  rust: [...general, 'rustc', 'cargo', 'pkg-config', 'libssl-dev'],
  game: [
    ...general,
    'cmake',
    'ninja-build',
    'libsdl2-dev',
    'libgl1-mesa-dev',
    'libvulkan-dev',
    'xvfb',
    ...browser,
  ],
};
export const environment = z
  .object({
    harness: z.enum(['codex', 'claude', 'hermes']).optional(),
    profile: z.enum(['personal', 'dedicated']).default('personal'),
    allowFullAccess: z.boolean().default(false),
    template: z.enum(['minimal', 'general', 'web', 'rust', 'game']).default('minimal'),
    packages: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9.+-]{0,63}$/))
      .max(80)
      .default([]),
    setup: z.string().min(1).max(8192).optional(),
    remoteControl: z.boolean().default(false),
    personality: z.enum(['pragmatic', 'friendly']).optional(),
    network: z
      .discriminatedUnion('type', [
        z.object({ type: z.literal('ssh') }).strict(),
        z.object({ type: z.literal('tailscale') }).strict(),
        z
          .object({
            type: z.literal('headscale'),
            server: z.url().refine((v) => {
              const u = new URL(v);
              return (
                u.protocol === 'https:' &&
                /^[a-zA-Z0-9.-]+$/.test(u.hostname) &&
                !u.username &&
                !u.password &&
                !u.search &&
                !u.hash &&
                u.pathname === '/'
              );
            }),
          })
          .strict(),
      ])
      .default({ type: 'ssh' }),
  })
  .strict()
  .refine(
    (s) =>
      !s.harness ||
      s.harness === 'codex' ||
      (!s.remoteControl && !s.personality && !s.allowFullAccess),
    'ACP guests use agent approvals without Codex preferences or Remote Control',
  );
export type Environment = z.infer<typeof environment>;

export const installAgent = `#!/bin/sh
set -eu
umask 077
mkdir -p "$HOME/.codex" "$HOME/Repos"
if [ ! -x "$HOME/.local/bin/codex" ]; then
  installer=$(mktemp)
  trap 'rm -f "$installer"' EXIT
  curl -fsSL --proto '=https' --proto-redir '=https' --max-time 120 https://chatgpt.com/codex/install.sh -o "$installer"
  CODEX_NON_INTERACTIVE=1 sh "$installer"
fi
"$HOME/.local/bin/codex" --version
if [ "$#" -gt 0 ] && [ ! -e "$HOME/.codex/config.toml" ]; then
  (set -C; printf 'personality = "%s"\\n' "$1" > "$HOME/.codex/config.toml")
fi
`;

export function unit(remote: boolean) {
  return `[Unit]
Description=RAW Codex agent
[Service]
WorkingDirectory=%h/Repos
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecCondition=%h/.local/bin/codex login status
ExecStart=%h/.local/bin/codex app-server${remote ? ' --remote-control' : ''} --listen unix://
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
UMask=0077
[Install]
WantedBy=default.target
`;
}
type Guest = {
  user: string;
  provider: string;
  publicKey: string;
  registration?: z.infer<typeof registration>;
  environment?: Environment;
};
export function cloudInit(config: Guest, name: string, id: string) {
  const { user, registration } = config;
  const settings = config.environment ?? environment.parse({});
  const acp = settings.harness && settings.harness !== 'codex' ? settings.harness : undefined;
  const dedicated = settings.profile === 'dedicated';
  const qemu = config.provider === 'proxmox';
  const vpn = settings.network.type !== 'ssh';
  const control =
    settings.network.type === 'headscale'
      ? new URL(settings.network.server).origin
      : 'https://controlplane.tailscale.com';
  const loginScript = `#!/bin/sh
set -eu
/usr/bin/tailscale up --login-server='${control}' --accept-routes=false --ssh=false
printf '%s\\n' '${control}' > /etc/raw-network
rm -f /etc/sudoers.d/raw-network
`;
  const keys = [config.publicKey];
  if (registration) {
    if (registration.workspacePublicKey.split(' ')[1] === config.publicKey.split(' ')[1])
      throw new Error('Use separate SSH keys');
    keys.push(registration.workspacePublicKey);
  }
  const run = ['runuser', '-u', user, '--', 'env', 'HOME=/home/' + user];
  const file = (path: string, content: string, permissions = '0644') => ({
    path,
    permissions,
    content,
    owner: 'root:root',
  });
  return (
    '#cloud-config\n' +
    JSON.stringify({
      hostname: name,
      manage_etc_hosts: true,
      disable_root: true,
      ssh_pwauth: false,
      users: [{ name: user, lock_passwd: true, shell: '/bin/bash', ssh_authorized_keys: keys }],
      package_update: true,
      packages: [
        ...new Set([
          'git',
          'curl',
          'ca-certificates',
          'tmux',
          'dbus-user-session',
          'python3',
          ...(dedicated ? ['sudo', 'nftables', 'diffutils', 'util-linux'] : vpn ? ['sudo'] : []),
          'bubblewrap',
          ...(acp === 'claude' ? ['npm'] : []),
          ...templates[settings.template],
          ...settings.packages,
          ...(qemu ? ['qemu-guest-agent'] : []),
        ]),
      ],
      write_files: [
        ...(vpn
          ? [
              file('/usr/local/sbin/raw-network-login', loginScript, '0755'),
              file(
                '/etc/sudoers.d/raw-network',
                user + ' ALL=(root) NOPASSWD: /usr/local/sbin/raw-network-login ""\n',
                '0440',
              ),
            ]
          : []),
        file(
          '/etc/raw-policy',
          settings.profile +
            ' ' +
            (acp ? 'manual' : settings.allowFullAccess ? 'allow-full' : 'workspace') +
            '\n',
        ),
        ...(!acp && !settings.allowFullAccess
          ? [file('/etc/codex/requirements.toml', requirements)]
          : []),
        ...(dedicated
          ? [
              file('/etc/raw-guest.nft', firewall(user)),
              file('/usr/local/sbin/raw-isolation', guard(user), '0755'),
              file('/etc/systemd/system/raw-isolation.service', guardUnit),
              ...['ssh.service', 'user@.service'].map((name) =>
                file('/etc/systemd/system/' + name + '.d/raw.conf', dependency),
              ),
              file(
                '/etc/sudoers.d/raw-isolation',
                user + ' ALL=(root) NOPASSWD: /usr/local/sbin/raw-isolation check\n',
                '0440',
              ),
              file(
                '/etc/ssh/sshd_config.d/00-raw.conf',
                'DisableForwarding yes\nPermitTunnel no\n',
              ),
            ]
          : []),
        file('/etc/raw-request', id + '\n'),
        file(
          '/usr/local/lib/raw/install-agent',
          acp === 'claude' ? claudeInstall : acp === 'hermes' ? hermesInstall : installAgent,
          '0755',
        ),
        ...(acp ? [] : [file('/etc/systemd/user/raw-codex.service', unit(settings.remoteControl))]),
        ...(settings.setup ? [file('/usr/local/lib/raw/setup', settings.setup, '0755')] : []),
      ],
      runcmd: [
        [
          '/bin/sh',
          '-ec',
          [
            'set -eu',
            ...(dedicated
              ? [
                  'systemctl daemon-reload',
                  'systemctl enable --now raw-isolation.service',
                  'sshd -t',
                  'systemctl reload ssh.service || systemctl is-active --quiet ssh.socket',
                ]
              : []),
            ...(qemu ? ['systemctl enable --now qemu-guest-agent'] : []),
            ...(vpn
              ? [
                  'if ! command -v tailscale >/dev/null; then',
                  '  f=$(mktemp)',
                  '  curl -fsSL --proto "=https" --proto-redir "=https" https://tailscale.com/install.sh -o "$f"',
                  '  sh "$f"',
                  '  rm -f "$f"',
                  'fi',
                  'systemctl enable --now tailscaled',
                ]
              : []),
            run.join(' ') + ' /usr/local/lib/raw/install-agent ' + (settings.personality ?? ''),
            ...(settings.setup ? [run.join(' ') + ' /bin/sh -eu /usr/local/lib/raw/setup'] : []),
            'loginctl enable-linger ' + user,
            'touch /etc/raw-bootstrap-complete',
          ].join('\n'),
        ],
      ],
    }) +
    '\n'
  );
}
