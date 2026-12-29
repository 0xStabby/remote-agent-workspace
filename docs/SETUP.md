[← Remote Agent Workspace](../README.md)

# Choose how to connect

Run `bash setup` in the project folder. Press Enter for local access. An unattended first run also defaults to local. Later runs reuse your settings. Stop the workspace first, then run `bash setup --configure` to switch modes. A new hostname may require a password sign-in and passkey registration.

| First run                                           | Access                                               |
| --------------------------------------------------- | ---------------------------------------------------- |
| `bash setup --local`                                | Only this computer, on port 4310 by default          |
| `bash setup --private`                              | The server’s existing Tailscale or Headscale network |
| `bash setup --domain desk.example.org`              | Your existing HTTPS reverse proxy                    |
| `bash setup --domain desk.example.org 192.168.1.20` | Caddy on that private address, port 8443             |

For an existing installation, put `--configure` before the option. For example, `bash setup --configure --local` returns to local access. Setup preserves the host inventory, data and other settings. Use `bash setup --help` for a reminder.

## Tailscale and Headscale

Sign in to your private network on the server and the devices you want to use. Limit network access to the owner. Setup reads the Tailscale CLI status. It never enrolls devices or changes your control server.

- **Tailscale** with a `.ts.net` name uses [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) on HTTPS port 443. Enable HTTPS on the tailnet and allow your account to run Serve. Issuing a publicly trusted certificate can make the machine name visible in certificate transparency logs. Setup refuses to replace existing Serve or Funnel configuration. It never enables Funnel.
- **Headscale** and other private DNS suffixes use Caddy 2 on the VPN IPv4 address, port 8443. Install Caddy on the server first. The generated URL uses the machine’s network DNS name if available, otherwise its VPN address. Follow the certificate steps below.

## Custom domain

Choose a dedicated name and point private DNS at the server or your reverse proxy. Setup does not change DNS records or install system services.

**Existing proxy** — Setup configures the browser origin. Configure your proxy to forward HTTPS and WebSockets to the workspace on the same machine. For example, inside an existing private Caddy site block for your hostname, add `reverse_proxy 127.0.0.1:4310`. Keep the listener private and use the port in your config. See [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).

**Managed proxy** — Install Caddy 2 and select one of the server’s private IPv4 addresses. Setup starts a separate Caddy process on that address only. It uses its own certificate authority and leaves system Caddy settings alone. For example, open `https://desk.example.org:8443` once your DNS and certificate trust are ready. Stop the app to stop its proxy. If another service uses port 8443, choose your existing proxy instead.

## Trust the private certificate

For managed Caddy, wait for the first startup and locate the root certificate at the path printed in the terminal. The default is `.data/proxy-data/caddy/pki/authorities/local/root.crt`. Transfer only that public certificate to each device over a trusted channel. Compare the SHA-256 fingerprint with the server copy before installing it as a trusted root.

```sh
openssl x509 -in .data/proxy-data/caddy/pki/authorities/local/root.crt -noout -fingerprint -sha256
```

Never share the CA private key or the whole data directory. Protect the data directory and its backups. A trusted CA can issue certificates for other sites. Remove trust from devices if you retire the CA. Once the certificate is trusted, visit the printed URL and check `/healthz` before signing in.

## Connect a development host

1. On the remote Linux machine, sign in to Codex and verify an existing app server is listening on a Unix socket. Check the installed binary path and socket path. Install Python 3 and Git for project operations and tmux for terminals.
2. Verify the SSH host key independently. Confirm the workspace service account can run `ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes dev@dev.example.org true` with the actual destination and key. The app ignores SSH aliases. Use an explicit identity and known-hosts file if necessary.
3. Add an object like [the example host](../ops/host.example.json) to the `hosts` array. The identity and known-hosts paths are on the workspace server. The binary, socket and project roots are on the remote host. Use a stable unique host ID.
4. Restart the workspace web service. Open **Machines**, confirm the host is online, and select **Add project**. Projects also appear automatically from accessible conversation directories under configured roots.

The optional `harness` field selects an adapter per host. It defaults to `codex`. Existing host entries work unchanged.

The adapter connects through `codex app-server proxy --sock` and uses the experimental app-server protocol. It does not install an agent, copy account credentials, upgrade a daemon or start another daemon against the same session history. The included protocol types target 0.154.0. Check compatibility before upgrading the remote installation.

## Claude Code and Hermes

RAW also supports experimental [Claude Agent ACP](https://github.com/agentclientprotocol/claude-agent-acp) and [Hermes ACP](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp/) connections. Install and sign in on the remote machine. Each host selects one harness. Different hosts can use different harnesses in the same workspace.

For Claude, install `@agentclientprotocol/claude-agent-acp@0.119.2` with its optional native dependency and Node.js 22 or newer. For Hermes, install Hermes Agent with its ACP extra, run `hermes acp --check` and complete `hermes acp --setup`. Ensure dependencies are available in a non-interactive SSH session. Test the host key and SSH identity as above.

```json
{
  "id": "dev-agent",
  "name": "Development",
  "target": "dev@dev.example.org",
  "harness": "claude",
  "acp": "/home/dev/.local/bin/claude-agent-acp",
  "identity": "/srv/raw/keys/dev",
  "knownHosts": "/srv/raw/keys/dev.known_hosts",
  "roots": ["/home/dev/Repos"]
}
```

Use `"harness": "hermes"` and set `acp` to the absolute path of the `hermes` executable for Hermes. RAW adds the `acp` argument. Omit `codex`, `socket`, `proxySudo` and `agentAccess`. The same transport settings work in `sshCandidates`.

**Use a trusted, isolated account.** RAW asks for the agent’s default manual mode and offers one-time decisions for permission requests. The harness determines which actions require approval. RAW does not sandbox ACP filesystem or network access. Do not enable unattended tools or grant access to secrets on the guest.

RAW supports listing and opening sessions, text history, streamed replies, image prompts when advertised, cancellation and one-time approval. If the agent advertises model choices, select a model in the composer. Otherwise configure it on the host. Codex-specific controls such as steering, goals, forks and sandbox selection are unavailable. RAW starts the agent over SSH. A broken connection can interrupt work. Sessions persist according to the agent's history rules and an empty session may disappear on reconnect. Check the remote session before resubmitting a prompt.

## Settings

| Setting             | Behaviour                                                                                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin`            | Exact browser origin. Use HTTPS outside loopback.                                                                                                                                      |
| `dataDir`           | Owner-only directory for the SQLite database, login state, preferences and recovery metadata. Keep it outside the web root.                                                            |
| `defaultPermission` | New chats use `workspace` by default. Other choices are `read-only` and `full`. Existing chats retain their daemon settings.                                                           |
| `capacityRecovery`  | Disabled by default. Enabling it can send a follow-up to capacity-limited conversations on all connected hosts, including while the browser is closed.                                 |
| `hostsFile`         | Optional trusted JSON array of additional hosts, refreshed every minute. Restart to apply changes to existing hosts or remove hosts.                                                   |
| `catalogueFile`     | Optional trusted JSON array of service entries. A ready entry such as `{"name":"Demo","status":"ready","url":"https://demo.example.org"}` permits that HTTPS origin in project frames. |
| `machineQueue`      | Optional absolute path for [reviewed Proxmox and Vultr requests](MACHINES.md). The external manager is a separate component.                                                           |
| `machineProviders`  | Optional named Proxmox and Vultr accounts with dedicated queues. See [manager setup](PROVISIONING.md).                                                                                 |
| `sshCandidates`     | Optional administrator-approved [SSH hosts](MACHINES.md) that a workspace user can verify and connect.                                                                                 |
| `plugins`           | List of enabled compiled plugins. The example enables none. See [Plugins](PLUGINS.md).                                                                                                 |

For remote access, keep the server on loopback and use a trusted HTTPS reverse proxy on your private network. Forward WebSocket upgrades, preserve the browser Origin and replace forwarded client headers. Allow enough request size for attachments. Use a dedicated origin with no other apps. The web app requires a live connection.

## Agent updates and model discovery

Open **Machines → Registered hosts** to check each online agent. An idle chat also offers updates for its machine. RAW checks the [OpenAI stable release channel](https://releases.openai.com/codex/channels/latest) while the app is open and caches the result for six hours. The request sends no project, account or conversation data. **Later** hides that prompt for a day in this browser.

**Update Codex** asks before installing the displayed release on that machine. For standard Linux standalone installs, RAW runs the official OpenAI installer in a temporary home as the SSH user, verifies the CLI version, retains the previous package and switches the CLI link. For package-managed installations use your package manager. This does not update RAW.

**Restart Codex** is a separate confirmation. Finish work in all clients first. RAW checks loaded threads and pending approvals before restarting a recognized `raw-codex.service` user service or `codex-remote-control.service` system service on the default socket. Other clients could start work after the check. The system service requires non-interactive restart permission. For custom services, restart the agent yourself. Restarting briefly disconnects clients.

**Claude Agent ACP and Hermes** use the same controls. RAW checks [Claude Agent ACP on npm](https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp) and [Hermes releases](https://github.com/NousResearch/hermes-agent/releases). RAW compares the recorded Hermes commit with the public release commit on GitHub. Only a release ahead of the installed revision qualifies. Externally managed installations and older Hermes guests without a recorded revision require manual updates.

On RAW-provisioned Linux guests, installing stages the selected package as the SSH user, checks the executable and replaces the managed launcher. The previous launcher remains in the release directory. Restarting reconnects the agent over SSH after checking for active work. This does not upgrade a separate Claude Code CLI. Session model choices come from the agent’s ACP configuration or model list and refresh when the agent reports a configuration change.

The selected chat checks its machine’s model list every 15 minutes while visible. Use **Refresh models** in the composer for an immediate check. The first list establishes a baseline. RAW suggests only a higher numbered version in the current model line. Older models, other variants and models without comparable version numbers remain available in the picker. **Try model** selects it for this chat’s next message without changing your new-chat default. Model IDs and dismissal choices are stored per machine in this browser.

## Start, stop and update

Run `bash setup` from the repository root as a regular user. It selects the pinned pnpm version through Corepack, an installed matching pnpm, or npm. It installs locked dependencies, builds the app, and starts the server in the foreground. On first use it creates `config.local.json` from [the example](../ops/config.example.json). Existing configuration is preserved.

Use Ctrl+C to stop the server. Run `node dist/server/main.js` to restart without rebuilding. After updating the source, stop the old process and run `bash setup` again. Use `WORKSPACE_CONFIG` to select an existing configuration file. Relative paths resolve from the repository root.

The first run writes an owner-only setup token to `.data/setup-token` by default. Read it locally in a second terminal with `cat .data/setup-token`. Keep the token private. Setup deletes the file when you set your password. Save your recovery codes separately.

Video processing requires FFmpeg and ffprobe on the workspace server. The terminal needs tmux on the connected host. Neither is required to try the empty workspace.

## App changes

Go to **Workspaces** and open **Tech support** in the workspace bar to start a chat about RAW. Connect a machine with a copy of the source and add its checkout as a project first. If exactly one project folder is named `remote-agent-workspace`, RAW suggests it. Check the machine and path, select a workspace, and choose **New app changes chat**. This browser remembers the project you used.

Setup does not create an infrastructure repository or provision machines. To work on your own infrastructure, add its directory as a separate project.
