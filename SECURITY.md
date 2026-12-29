# Security model

Remote Agent Workspace is a single-owner administration tool. Anyone with a workspace session can use the configured SSH accounts, read conversations, interact with agents and open terminals. There is no separation between users.

## Deployment

- Keep the listener on loopback. Use a dedicated private HTTPS origin for access from other devices. Never expose the setup endpoint or workspace directly to the public internet.
- Run the service as an unprivileged account. Restrict the configuration, data directory, SSH identities, inventory and service catalogue to trusted administrators. Keep the setup token and recovery codes out of logs and issue reports.
- Pin host keys. Prefer dedicated remote accounts with minimal permissions. Leave `proxySudo` unset. Setting it to true requests non-interactive sudo for the daemon proxy and grants access to the elevated daemon.
- Keep management credentials and infrastructure state off development machines. Network policies, mounts and accessible credentials determine what a compromised VM can reach.
- Keep backups private. The workspace database contains authentication and navigation state. Session transcripts stay with the remote daemon. Attachments may persist on remote hosts after a conversation ends.

## Permissions and files

Configured roots constrain the project browser and normal project operations. Linked artifacts and image previews can read files accessible to the remote SSH user outside those roots. Terminals run with that user's permissions. Agent sandbox settings alone cannot constrain these other features.

New chats use workspace writes with approval on request and restricted network access. Full mode permits unrestricted agent filesystem and network access without approval prompts. Use it only on a suitably isolated machine. A disconnected request may have succeeded. Inspect state before repeating a mutation.

Public link previews can contact external sites referenced in chat. The service checks resolved addresses and redirects and restricts response size. Project frames connect from your browser to configured services. The optional Vultr catalogue contacts the provider for public plans and regions. Treat third-party code, terminal output, linked artifacts and model responses as untrusted.

## Reporting a problem

Use private vulnerability reporting on the hosting platform when available, or contact the maintainer privately. Include affected versions, impact and a minimal reproduction with synthetic data. Never post credentials, host inventories, transcripts or live reproduction targets.
