<p align="center">
  <img src="public/app-icon-192.png" width="80" alt="RAW">
</p>

<h1 align="center">Remote Agent Workspace</h1>

<p align="center">
  Manage coding agents across your machines from one self-hosted workspace.<br>
  Run tasks side by side on desktop and pick them up from your phone.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/SETUP.md">Connect a machine</a> ·
  <a href="docs/MACHINES.md">VM provisioning</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src="docs/screenshots/workspace.png" alt="Two Codex conversations side by side, showing trail search benchmarks and an elevation chart code change">
</p>

## Quick start

On **Linux with Node.js 24+** and npm or Corepack, run this from the project folder.

```sh
bash setup
```

Choose where to use it on the first run.

| Choose                  | How it connects                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------- |
| **1 · This computer**   | Press Enter to use it locally at [127.0.0.1:4310](http://127.0.0.1:4310).              |
| **2 · Private network** | Use an existing Tailscale or Headscale connection to reach it from your other devices. |
| **3 · Custom domain**   | Use your own HTTPS proxy or let Caddy serve a private address.                         |

Open the URL printed by setup. Run `cat .data/setup-token` privately in a second terminal, set a password and save your recovery codes.

[Back up and restore RAW](docs/RECOVERY.md) covers workspace data, SSH identities, guests and optional provisioning state.

See [network setup](docs/SETUP.md) for HTTPS requirements. Run `bash setup --configure` to change how you connect.

<details>
<summary><strong>Prefer to have an agent set it up? Copy this prompt.</strong></summary>

```text
Set up Remote Agent Workspace from this checkout. Read README.md and SECURITY.md,
check the prerequisites and preserve any existing configuration.
For a new installation, ask whether I want local, private network or
custom domain access. Follow docs/SETUP.md and run bash setup with the
matching option as a regular user. Keep access private and verify /healthz.
Leave it running. Tell me the URL, setup-token file path and any DNS or
certificate steps left. Never print the token, passwords or keys in chat.

If I supply an SSH host, follow docs/SETUP.md to connect its existing
Codex daemon. Verify its host key and ask me for any missing details.
Do not restart the daemon, change its permissions or expose a public URL.
```

</details>

RAW supports Codex and experimental [Claude Code and Hermes adapters](docs/SETUP.md#claude-code-and-hermes). The first launch works without a VM. [Connect an existing Codex host over SSH](docs/SETUP.md) when you're ready to start a conversation.

> **Keep it private.** This is a single-owner app. Anyone signed in can use the connected SSH accounts and terminals. Read the [security guide](SECURITY.md) before adding hosts.

## Review a repository

Open **Repository** on a project page or add the **Git** widget. Start at the root of a Git checkout. Browse a branch or commit without switching the checkout. Markdown links and images use the selected snapshot.

- **Committed** shows the selected Git tree. **Staged** shows the index. **Working tree** includes untracked files and omits ignored untracked files.
- **Commits** shows history and patches. **Changes** compares the local index and working files, even when browsing another branch.
- **Review** checks the selected files and reachable history for possible secrets and personal details. Inspect findings and skipped files before publishing. The scan can miss sensitive content.
- **Git actions** in the widget operate on the actual checkout. Browsing alone never pushes changes.

## Follow work across projects

**Agent wall** shows the latest reply from each conversation. Pin a task, filter by project or send a follow-up without opening each thread.

<p align="center">
  <img src="docs/screenshots/agents.png" alt="Agent wall with six example conversations across three projects">
</p>

## Take the workspace with you

<table>
<tr>
<td width="34%" valign="top">
<img src="docs/screenshots/phone.png" width="100%" alt="Mobile view of the elevation chart conversation with both project tabs available">
</td>
<td valign="top">

### Switch screens

Desktop panes become tabs on a phone. Open a conversation where you left off, review a reply or send the next instruction. Install the web app on your home screen over [private HTTPS](docs/SETUP.md#settings).

### Review changes

Inspect diffs, browse files and open a terminal alongside the conversation. Attach screenshots, PDFs and videos, or preview a document directly in chat.

### Bring your own machines

Use one development box or several SSH hosts. Connect to installed agents over SSH. Optional [Proxmox, Vultr, Hetzner Cloud, DigitalOcean and AWS EC2 requests](docs/MACHINES.md) go through a separate provisioning manager.

</td>
</tr>
</table>

_Screenshots show the running app with sample conversations._

[Configuration](docs/SETUP.md#settings) · [Plugins](docs/PLUGINS.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY.md)

Remote Agent Workspace is an independent project unaffiliated with OpenAI.
