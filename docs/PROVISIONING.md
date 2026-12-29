# Standalone provisioning manager

RAW works with existing SSH hosts without Terraform. This optional Linux CLI handles a new, dedicated queue per provider instance. It runs on demand under a separate operator account. **Do not point it at an existing Terraform stack, queue, state file or managed guest.** Existing external managers continue using their own queues.

The manager creates a Linux guest, installs the selected agent and waits for the operator to [verify the host and enroll it](#enroll-a-guest). For an existing machine use [SSH registration](MACHINES.md). Provider support has been tested with mock plans. Before using real resources, confirm the image, available capacity, network isolation, provider billing and recovery route.

## Setup

Use Node 24, the repository dependencies, Linux flock and Terraform 1.15.6 on the operator machine. Run the following commands from the source checkout. The compiled entry point is also available as `node dist/infrastructure/manager/cli.js`. Keep provider credentials and manager state inaccessible to RAW and its agents. Give the manager only the privileges needed for its own guests. A user with unrestricted shell access to the manager can act as its operator.

1. Create a dedicated review group containing the manager and the workspace service. Create an empty queue owned by the manager with this group and mode 2750. For example, with those accounts already configured, run `sudo install -d -o raw-manager -g raw-review -m 2750 /srv/raw/lab`. Refresh group memberships.
2. As the manager, create a private configuration outside the checkout with mode 0600. Use a dedicated token and the public key of an ordinary guest login. Keep the private key separate. Choose one example below.
3. Run `pnpm manager "$HOME/.config/raw/lab.json" setup`. This creates a group-writable request directory and a manager-controlled status directory. Setup refuses nonempty queues. A private marker binds this queue to the account.
4. Give the web service only the corresponding `machineProviders` entry described in [Machines](MACHINES.md). Permit write access only to the requests subdirectory. Restart RAW after changing its configuration.

### Proxmox

Use a TLS endpoint trusted by the operator machine and an API token in the provider's user and token ID format. Choose an existing cloud image compatible with UEFI and cloud-init, a datastore accepting snippets, a bridge on an isolated network and a reserved slot per approved name. This configuration selects an existing image, with no image overwrite. Verify static addresses in your network inventory. The manager checks allocated slots and cluster VM IDs. For static slots, discovery also reads current and pending VM and container network settings across the cluster and addresses on the selected node. Give the operator read access to those guest configurations. The manager checks declared addresses and does not retain the responses. Keep checking IP allocations outside Proxmox, including DHCP leases and addresses set inside a guest.

```json
{
  "provider": "proxmox",
  "instance": "lab",
  "queue": "/srv/raw/lab",
  "token": "REPLACE",
  "user": "dev",
  "publicKey": "ssh-ed25519 REPLACE",
  "endpoint": "https://cluster.example.org:8006",
  "node": "lab",
  "storage": "disks",
  "snippets": "files",
  "image": "files:iso/guest.img",
  "bridge": "vmbr2",
  "vlan": 200,
  "dns": ["192.0.2.1"],
  "cpu": "host",
  "minimum": 0,
  "extraDisks": [],
  "tags": ["raw"],
  "slots": {
    "example": { "vmid": 1234, "address": "dhcp" },
    "example-static": { "vmid": 1235, "address": "192.0.2.12/24", "gateway": "192.0.2.1" }
  }
}
```

Run `pnpm manager "$HOME/.config/raw/lab.json" discover` to inspect visible nodes, active stores, bridges, images on the configured image store and reserved slot availability. The operator token needs read access to these inventories and all cluster VM IDs and names. A partial inventory can hide conflicts.

Planning and approval each check the selected node, CPU count, free memory, bridge, image, snippet storage and disk space. The manager budgets the full size of every disk plus 1 GiB overhead, then leaves 5% of total datastore capacity and 2 GiB of node memory free by default. Adjust `reservePercent` and `reserveMemory` in the operator configuration. These checks cannot reserve capacity against concurrent changes outside the manager. For thin pools, also verify the underlying physical pool and metadata before approving.

Static IPv4 slots must be unique and use an on-link gateway if specified. Reserve addresses outside DHCP pools. Use DHCP for networks that assign their own addresses.

The minimum memory and disk sizes are in GiB. Zero minimum disables ballooning. Omit VLAN for an untagged network.

### Offer configuration choices in Machines

For a standalone Proxmox queue, optionally add a `layouts` array to the account above. Each entry is a complete choice. The following example adds a browser development configuration with a second disk.

```json
{
  "layouts": [
    {
      "id": "browser",
      "label": "Browser development",
      "template": "web",
      "image": "files:iso/guest.img",
      "node": "lab",
      "storage": "disks",
      "snippets": "files",
      "cpu": "host",
      "minimum": 4,
      "extraDisks": [64],
      "bridge": "vmbr2",
      "vlan": 200,
      "dns": ["192.0.2.1"],
      "tags": ["dev"]
    }
  ]
}
```

Run `pnpm manager CONFIG discover browser` to check that configuration. After queue setup, run `pnpm manager CONFIG publish-options` to share the approved choices and reserved names with signed-in users. Use a compatible image for each OS. All slots in an account must be appropriate for every offered network. Use separate queues for incompatible address pools. The account controls isolation, permissions, network enrollment, extra packages and custom setup across choices. The browser receives the configuration details and access policy. Credentials, keys and setup script contents stay with the operator.

Run `publish-options` again after edits. The manager rejects requests for a stale catalogue. Review outstanding requests before changing the catalogue. Keep the previous account settings for interrupted operation recovery. To return to a single configuration after resolving those requests, remove `layouts` from the account and remove only `status/proxmox-options.json` from that queue. Existing external managers keep their original contract.

### Vultr

Use a separate empty queue. Replace the example SSH source with the operator's approved public IPv4 address. The firewall allows port 22 from that address only. Confirm the OS ID, plan availability and region in your account. A running instance incurs charges and stopping it can leave billable resources. Retirement currently requires an operator outside RAW.

```json
{
  "provider": "vultr",
  "instance": "cloud",
  "queue": "/srv/raw/cloud",
  "token": "REPLACE",
  "user": "dev",
  "publicKey": "ssh-ed25519 REPLACE",
  "source": "192.0.2.10",
  "os": 2284,
  "backups": false,
  "ddosProtection": false,
  "regions": ["yto"],
  "plans": ["vc2-2c-4gb"]
}
```

Only the operator configuration can enable automatic backups or DDoS protection. Both are off by default. The browser requests the base plan. The manager checks [regional availability](https://api.vultr.com/v2/regions/yto/availability), [plan specifications and prices](https://api.vultr.com/v2/plans), and the published rates for any enabled [backups](https://docs.vultr.com/support/platform/billing/how-much-does-it-cost-to-enable-automatic-backups) or [DDoS protection](https://docs.vultr.com/support/platform/billing/how-much-does-ddos-protection-cost). The review lists the estimated monthly total in USD before taxes and usage charges. Check account eligibility, quota and billing terms separately.

Approval repeats the lookups. If the quote, capacity or service options change, review a fresh plan. If the base price changes, decline and submit a new request. If a fee page is unavailable or its published wording changes, the manager refuses paid add-ons until the rate can be verified. Recovery uses the original review without requesting another purchase.

### Hetzner Cloud and DigitalOcean

These experimental adapters use separate standalone queues. They support creation, status, enrollment and disconnection. Plan for manual cleanup through the provider, including any firewall, tag or public IP left after a partial creation. RAW power controls and destruction are disabled for these accounts. Disconnecting a host leaves billing active.

Use a dedicated account or project with an existing SSH key. The manager verifies that its public key matches the provider key ID. The firewall permits SSH from one IPv4 address. Both the operator and RAW need access from that address or an independently verified private connection. Check firewall attachment and root login policy in the provider console before using the guest.

```json
{
  "provider": "hcloud",
  "instance": "lab",
  "queue": "/srv/raw/lab",
  "token": "REPLACE",
  "user": "dev",
  "publicKey": "ssh-ed25519 REPLACE",
  "source": "192.0.2.10",
  "keyId": 12345,
  "options": [{ "region": "fsn1", "plan": "cx23" }]
}
```

For DigitalOcean use `digitalocean`, its own instance and queue, account key ID, token and choices such as `{"region":"nyc3","plan":"s-1vcpu-2gb"}`. Examples do not guarantee stock or account eligibility. Both adapters use Ubuntu 24.04 on x86-64.

After setup, run `pnpm manager "$config" publish-options` for that account. The manager queries [Hetzner Cloud](https://docs.hetzner.cloud/reference/cloud) or [DigitalOcean](https://docs.digitalocean.com/reference/api/digitalocean/) and publishes only the approved combinations. Every option must resolve. Keep the list small and remove unavailable entries. RAW accepts the catalogue for 15 minutes. Republish to refresh it. No background polling of paid accounts is required.

The estimates include IPv4 and exclude tax and usage charges. The manager repeats the lookup at plan and approval. A changed price or image requires fresh review. Approval requires the interactive `BILL` phrase. Verify quota, fees and the provider recovery path separately.

### AWS EC2

Use a dedicated AWS account or an isolated development VPC with a suitable subnet. Configure one region and subnet per manager instance. RAW creates a security group and an on-demand Linux instance with a public IPv4 address, IMDSv2 and an encrypted gp3 root volume. Confirm the internet gateway, route table, network ACLs, SSH source and outbound access before creating a guest. The instance has no IAM role. Allow for cloud-init and any account-level policies when checking access.

Install AWS CLI v2 on the manager. Use a dedicated shared credentials file with a `[default]` section, owned by the operator and mode 0600. Prefer temporary credentials with a session token and enough lifetime for review and apply. Avoid granting access to unrelated workloads. The operator needs STS identity, EC2 description and key lookup, Price List access, and the permissions to provision and tag these specific resources. Terraform checks the configured account ID. Keep credentials and private account settings outside RAW.

```json
{
  "provider": "aws",
  "instance": "east",
  "queue": "/srv/raw/east",
  "user": "dev",
  "publicKey": "ssh-ed25519 REPLACE",
  "source": "192.0.2.10",
  "credentialsFile": "/srv/operator/aws-credentials",
  "account": "123456789012",
  "region": "us-east-1",
  "subnet": "subnet-0123456789abcdef0",
  "vpc": "vpc-0123456789abcdef0",
  "keyName": "dev",
  "image": "ami-0123456789abcdef0",
  "disk": 32,
  "plans": ["m6i.large"]
}
```

Replace the examples with your account's values. Select an official Canonical Ubuntu 24.04 amd64 server AMI with one gp3-backed root disk, a subnet without automatic IPv6 assignment, and an existing key pair matching the manager's public key. Choose non-burstable, EBS-only virtual instances. Keep the generated [EC2 user data](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html) within 16 KiB.

Run `pnpm manager "$config" publish-options` after setup. Each offer expires in 15 minutes. The manager verifies account, key, network, AMI, [zone offerings](https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-instance-type-offerings.html) and [AWS Price List](https://docs.aws.amazon.com/cli/latest/reference/pricing/get-products.html) rates again during planning and approval. A zone listing does not guarantee capacity. The monthly estimate uses 730 hours of compute and public IPv4 plus the configured gp3 volume. Hourly estimates spread storage over those hours. Taxes, network transfer, discounts and additional usage are excluded.

Check the manager's cost breakdown before confirming `BILL`. AWS support is experimental. Use the provider console to verify the instance, preserve work and handle retirement or partial failures. Disconnecting or stopping a guest can leave billable resources. RAW power actions and destruction are disabled for EC2.

## Guest environment

Use a fresh Ubuntu cloud image with cloud-init, systemd, a working package mirror and outbound HTTPS. Add these optional fields to the manager configuration before planning. The top-level `publicKey` belongs to the manager’s guest login. Use a distinct key pair for RAW. Each private key stays with the service that uses it. The manager needs the workspace key’s public half and its absolute path on the RAW server.

```json
{
  "environment": {
    "template": "general",
    "profile": "personal",
    "allowFullAccess": false,
    "remoteControl": false,
    "network": { "type": "ssh" },
    "packages": ["tree"],
    "setup": "mkdir -p \"$HOME/Repos/example\""
  },
  "registration": {
    "managerIdentity": "/home/operator/.ssh/guest",
    "workspaceIdentity": "/etc/raw/ssh/guest",
    "workspacePublicKey": "ssh-ed25519 REPLACE_WITH_A_DIFFERENT_PUBLIC_KEY"
  }
}
```

| Template  | Installed tools                                                                        |
| --------- | -------------------------------------------------------------------------------------- |
| `minimal` | Git, curl, Python 3, tmux, bubblewrap, user services and the selected agent            |
| `general` | Minimal plus build tools, Python environments, jq, ripgrep and unzip                   |
| `web`     | General plus distribution Node.js, npm, fonts and browser libraries                    |
| `rust`    | General plus Rust, Cargo, pkg-config and OpenSSL headers                               |
| `game`    | General plus CMake, Ninja, SDL2, graphics libraries, Xvfb, fonts and browser libraries |

The optional `setup` shell script runs as the guest user. Make it safe to repeat. Use absolute paths or `$HOME`. Keep credentials out of user data, which appears in provider records and Terraform files. Browser requests cannot select arbitrary scripts or packages. The optional `personality` setting accepts `friendly` or `pragmatic` when creating a new Codex configuration. Existing settings and sessions are preserved.

The default network uses the guest SSH address. To use a private overlay, set `network` to `{"type":"tailscale"}` or `{"type":"headscale","server":"https://vpn.example.org"}`. The guest installs Tailscale and allows one fixed login command. On the guest run `sudo /usr/local/sbin/raw-network-login` from a trusted console or a verified SSH connection. Complete interactive approval with your network administrator. The helper removes its sudo rule after success. No enrollment key is embedded in the plan. Ensure the selected network permits the manager and RAW to reach guest SSH, then restrict external access as appropriate.

### Choose the guest boundary

New managed Codex guests start with workspace access or a stricter site default. By default, RAW refuses full permissions and installs a root-owned Codex requirements file allowing workspace-write and read-only modes. Setting `environment.allowFullAccess` to `true` before creating a guest lets the owner select full permissions per conversation. Full permissions can change or delete anything the guest account can reach, including credentials. The setting never grants general sudo. Existing external hosts keep their configured behavior.

- **Personal** uses the guest network as configured. RAW adds no host mounts and sends only public SSH keys. For a user-managed network, select `ssh` and provide routing and firewall policy independently.
- **Dedicated** sets `environment.profile` to `dedicated`. Use a clean Ubuntu image with systemd-resolved on `127.0.0.53`, nftables support and OpenSSH drop-ins. A root service limits the guest user's outbound connections to public IPv4 TCP ports 80 and 443 and local DNS. Replies to incoming connections remain possible. New connections to private IPv4 ranges, overlay addresses, link-local metadata and IPv6 are blocked. SSH forwarding is disabled. Use HTTPS for Git remotes. Choose the profile before provisioning and keep emergency console access.

During dedicated enrollment the manager checks the running firewall against its startup rules, SSH forwarding, supplemental groups, common shared filesystems, home bind mounts and container sockets. It refuses registration if checks fail. Resolve the underlying issue from the trusted provider console. Recheck after changes with `sudo -n /usr/local/sbin/raw-isolation check` as the guest user.

The guest firewall applies to the agent account. It does not filter system services or guarantee isolation from a public address, a proxy, an exposed local socket or a compromised guest OS. Use an isolated subnet and upstream ACLs that deny management networks, other guests and cloud metadata. Check those boundaries from a disposable guest before allowing sensitive work. Avoid host mounts, forwarded agents, infrastructure tokens and personal logins. Use a separate guest identity with short-lived, project-specific credentials. The interactive account and agent share a home directory.

## Review a request

```bash
config="$HOME/.config/raw/lab.json"
pnpm manager "$config" list
pnpm manager "$config" plan "$request_id"
pnpm manager "$config" status "$request_id"
```

Set `request_id` to a UUID from the queue. Check the account, resource addresses, network, host permissions and any monthly charges. Inspect the full plan with `terraform show review.tfplan` inside the private request directory on a trusted terminal. Plan output can contain sensitive information. Use `pnpm manager "$config" decline "$request_id"` to decline a pending request.

Only the human operator should run `pnpm manager "$config" approve "$request_id"` after reviewing the plan. The interactive prompt requires the exact account, name and digest, with a distinct BILL phrase for paid resources. A browser submission or an agent request gives no approval. Reviews expire after 15 minutes. Edits to the request, configuration, credentials, templates, state or saved plan invalidate approval. Changed quotes require a fresh review. Never reuse the old amount to bypass a failed availability check.

Any future browser approval path must authenticate the operator independently of the normal workspace session, bind the signed decision to the plan digest and expiry, reject replay and require a separate confirmation for charges or deletion.

## Select an agent

The manager uses Codex by default. On an x86-64 Ubuntu guest, set `environment.harness` to `claude` or `hermes` for [experimental ACP support](SETUP.md#claude-code-and-hermes). This applies to any compute provider. Use a fresh guest and leave Remote Control and full access disabled. Omit the Codex personality setting.

The guest installer runs under the guest account. It installs Claude Agent ACP 0.119.2 with a local Node runtime, or Hermes at a pinned source revision with its locked ACP dependencies. Complete sign-in in your own guest terminal.

- For Claude run `~/.local/share/raw/claude/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude auth login`.
- For Hermes run `~/.local/share/raw/hermes/source/.venv/bin/hermes acp --setup`.

Check network and credential access before using either agent. Manual approvals are enforced by the harness and provide no RAW sandbox. On re-enrollment, the manager checks credentials and negotiates ACP on the pinned SSH connection. Skip Codex service, socket and mobile pairing steps for these agents.

## Enroll a guest

1. Wait for cloud-init to complete. Obtain the guest’s Ed25519 public host key from `/etc/ssh/ssh_host_ed25519_key.pub` through a trusted provider console or another authenticated channel. Confirm its request UUID in `/etc/raw-request` and its hostname. Never trust a key solely from an unauthenticated network scan.
2. Save a private mode 0600 file on the manager containing `{"address":"192.0.2.12","key":"ssh-ed25519 REPLACE_WITH_VERIFIED_HOST_KEY"}`. For an overlay, supply its enrolled IPv4 address. Otherwise use the Terraform address.
3. Run `pnpm manager "$config" enroll "$request_id" /absolute/path/to/proof.json`. This pins the key and checks guest identity, network, bootstrap completion and login. For Codex, if RAW shows **Sign in**, run `~/.local/bin/codex login --device-auth` in your own guest terminal and complete authentication privately. Verify with `~/.local/bin/codex login status`. Never copy another host’s login directory.
4. Run the same enrollment command again. For Codex, the manager uses an existing socket when present. Otherwise it enables the user service with startup and crash recovery. A successful agent handshake publishes the ordinary workspace identity and pinned key path to the queue inventory. RAW discovers the host on its next inventory refresh. Verify that **Machines** shows it online, then choose **Add project**.
5. If you opted into Remote Control, run `~/.local/bin/codex remote-control pair` privately on the guest and complete pairing. Open a conversation on that guest from your phone. Record your independent check with `pnpm manager "$config" confirm-mobile "$request_id"`. This is an operator attestation. RAW cannot infer mobile pairing from the local socket.

If enrollment fails, inspect the current step with `status`. Check `cloud-init status --long`, `systemctl --user status raw-codex.service`, key ownership and network reachability. Resolve a changed key or address independently before attempting recovery. Repeating enrollment never repeats Terraform apply. A successful enrollment and a live workspace connection are separate checks. If the manager connects but RAW does not, verify that RAW can read its own key, the inventory and the pinned host file.

## Recovery

See [Back up and restore RAW](RECOVERY.md) for the complete inventory, off-host storage and restore checks.

Private files live in `~/.local/share/raw/infrastructure/PROVIDER/INSTANCE/UUID/`. Each UUID has its own declaration, lockfile, saved plan, journal and Terraform state. Each instance serializes operations. A killed process releases its manager lock. If a Terraform process is still active, wait for it to exit and inspect its state lock before taking further action.

- After an interrupted apply, run `status` to publish **check**. Inspect the provider and authoritative state. The CLI blocks repeated approval, replanning and decline for uncertain operations.
- Run `pnpm manager "$config" recover "$request_id"` only after inspection. It checks the original review against the request and configuration, initializes locked dependencies and requires a fresh Terraform plan with zero changes before reading outputs. It never retries apply. Partial resources, missing state or changed credentials need manual reconciliation.
- For an optional offline backup, create a private parent directory with mode 0700 and run `pnpm manager "$config" backup /absolute/private/new-snapshot`. The copy contains sensitive **plaintext**. Use encrypted storage, keep an independent off-host copy and protect it against modification. The checksums detect corruption. They do not authenticate the backup.
- Separately protect the account configuration, queue including its marker, SSH identities, trust files, RAW database and actual guest disks. The snapshot excludes those and the downloaded provider cache. Backups of Terraform state cannot recover guest files.
- Stop writers, retire the previous active manager and restore the configuration and queue with their original ownership. Restore only to an empty instance with `pnpm manager "$config" restore /absolute/private/new-snapshot`. Never run commands inside the backup. Check the manifest, resource IDs, state lineage and serial against the provider. Restored pending reviews require inspection. Reconcile before allowing further changes.

## Vultr cost report

Run `pnpm manager CONFIG costs` with a standalone Vultr account. This on-demand command uses read-only provider requests. Keep the JSON report private. It includes three distinct figures in USD.

- **Issued invoices** show the provider's charges across the entire account, including other services. The report returns the first page of up to 100 records, the total record count and whether more invoices exist.
- **Pending charges** come from the account endpoint. These can change before invoicing.
- **Managed estimates** compare each recorded VM's original approved monthly quote with current regional list prices. RAW checks the provider ID, label, region and plan, then prices the originally approved add-ons using the current published schedules. Estimates exclude later add-on changes, discounts, tax and usage charges. Powering off a server can leave charges in place.

Missing billing access or an unavailable rate yields `null`. A missing or changed instance prevents a complete managed total. The report includes retrieval times and source URLs. Provider invoices remain authoritative. The [billing API](https://github.com/vultr/govultr/blob/master/billing.go) and [account API](https://github.com/vultr/govultr/blob/master/account.go) are accessed by the operator only. No account credentials or invoice data go into the web queue.

## Reviewed power controls

Power controls are opt-in per registered guest on a standalone Proxmox or Vultr queue. Use the original creation request UUID and the same operator account and private state directory. Never run these commands on an imported machine or a shared external queue.

1. Run `pnpm manager CONFIG power-sync UUID` to check the registered guest against Terraform state and the provider, and publish a fresh list of available actions. Repeat to refresh an idle machine. This performs provider reads only.
2. In Machines, request an available action. Run `pnpm manager CONFIG list` to see pending power requests. To decline, use `pnpm manager CONFIG power-decline UUID`.
3. Run `pnpm manager CONFIG power-review UUID`. Check the exact target and current state. Save work, check backups and arrange console recovery before interrupting sessions. Type the displayed phrase only if authorized. Approval expires after five minutes. The manager rechecks identity, revision, availability and action before sending one provider request.
4. Inspect the provider console and task record. For a restart, verify a new boot and test login. Use `pnpm manager CONFIG power-resolve UUID` only after verifying success. If the operation definitively failed, use `pnpm manager CONFIG power-failed UUID`. Both require interactive confirmation. If uncertain, leave it locked and investigate. Neither command sends another power request.

Proxmox uses start, graceful ACPI shutdown without forced fallback, and reboot. Pending changes and a mismatched VM ID, node or network identity block execution. Missing capacity information or insufficient reserves disable start and restart. Check underlying pool headroom and guest configuration independently. Vultr uses start, halt and reboot. Halt can interrupt writes and does not release billable resources.

The manager saves an uncertain result before sending a mutation. It will not retry after a crash, timeout or lost response. A provider acknowledgement alone does not establish successful completion. Power operations leave Terraform state intact. A stopped VM can differ from its original startup declaration, so review any later Terraform plan for unexpected starts. Restored backups invalidate old power selections. Verify the guest and resync before requesting another operation.

### Disconnect and reconnect a managed machine

Save work and let active commands finish. Run `pnpm manager CONFIG disconnect UUID` from an interactive manager terminal. Check the target and type the displayed confirmation. Resolve or decline outstanding power requests first.

Within one inventory refresh (normally a minute), RAW closes its agent connection and detaches its terminal clients. The guest, remote tmux sessions, agent, SSH pins, projects, allocation and Terraform state remain. Existing operations may finish. This does not revoke SSH credentials, stop the VM or end billing. Only a standalone manager can disconnect its own registered guests.

Run `pnpm manager CONFIG enroll UUID /absolute/path/to/proof.json` to reconnect with the same verified identity. Failed checks leave the host unavailable. Repeat mobile verification if enabled and run `power-sync` again to enable power controls.

### Schedule a one-time shutdown

Set `"scheduledShutdown": true` in the private manager account configuration and run `pnpm manager CONFIG power-sync UUID` on a registered, running guest. The manager needs a running systemd user session with `systemd-run` and a stable path to Node, the RAW checkout and the configuration. Keep the user session available through the scheduled time. No timer is installed by default.

1. In **Machines → Stop**, select **At a scheduled time**. Enter local time, verify the UTC conversion and request the schedule. Choose a time at least one minute and at most 30 days ahead, allowing time for approval.
2. Use `pnpm manager CONFIG power-review UUID` to review the guest and exact UTC instant. Confirm only if stopping is authorized, including any work that might start before then. Save work first. A Vultr halt may interrupt writes and billing can continue.
3. Check `pnpm manager CONFIG list` and `systemctl --user list-timers 'raw-shutdown-*'`. To cancel before execution, run `pnpm manager CONFIG power-cancel UUID`. This revokes the private approval before stopping the timer. Resync to request another action.
4. Verify the result at the provider and use the normal power reconciliation commands. An approved timer does not guarantee a shutdown. Transient timers can be lost on reboot or logout. Manager lock contention, failed checks or a changed guest can also prevent execution. If the five-minute window elapsed with the schedule still present, cancel it and inspect the guest. Resync after a cancellation or missed shutdown.

The timer calls `power-run` with a single-use revision. It cannot start, reboot or delete a guest. It consumes the approval before contacting the provider and records an uncertain result before sending the stop. Late callbacks and restored approvals cannot initiate a shutdown. Cancel pending schedules before changing the manager configuration, moving RAW or restoring manager data.

### Permanently remove a standalone managed guest

This operation deletes the guest and its managed disks. Only the standalone manager can request it, from an interactive terminal. Disconnecting, stopping, closing RAW or reaching a scheduled shutdown never grants permission to delete. Imported SSH hosts and external inventory are ineligible.

1. Resolve outstanding power operations. Pause writers, disconnect the guest and wait for RAW to detach. Keep the guest running for the final SSH checks. Follow [work preservation and recovery](RECOVERY.md#preserve-work-from-a-managed-guest), including an independent copy and a restore rehearsal. Back up databases, external volumes and anything outside the project root separately.
2. Check the provider console for other users, snapshots, attached storage, shared resources and billing. Confirm that the resource IDs and disks belong exclusively to this guest.
3. Run `pnpm manager CONFIG destroy UUID /absolute/path/to/saved-copy`. Check every address, the target and the archive digest. Only type the displayed confirmation if you authorize permanent deletion. Approval expires after 15 minutes. The manager compares the guest files again and applies only the reviewed deletion plan. Changes to the original configuration, credentials, module, state or saved creation approval can block removal. Investigate mismatches without weakening the checks.
4. Once the manager records `removal-check`, inspect the actual provider task history, remaining disks, firewall or initialization files, network membership and charges. Revoke any remaining guest credentials. Only after confirming deletion, run `pnpm manager CONFIG destroy-confirm UUID`. The manager requires a newer empty state with the same lineage and a second confirmation. It retires the disconnected inventory entry and SSH pin. The original name remains reserved and the private journal and archive remain available.

If the provider times out or the manager stops, follow [interrupted removal recovery](RECOVERY.md#interrupted-removal). Never run a second deletion to resolve an uncertain result.

### Temporary guest access

After enrolling a standalone guest, run `pnpm manager CONFIG lease UUID MINUTES` from the manager terminal. Choose 1 to 43,200 minutes. Confirm the target and UTC end time. Machines shows the deadline in your local time. Clone a repository and work normally. Set the lease before approving any separate shutdown schedule.

At the first successful inventory refresh after expiry, RAW detaches its terminals and agent connection and stops discovering that guest. Allow about a minute with a healthy inventory. This convenience feature relies on the web server clock and readable inventory. It cannot enforce a security deadline, terminate guest processes, revoke SSH credentials, release storage or end billing. Use independent credential expiration where required.

For continued use, resolve pending power actions, run `disconnect` and verify enrollment again. A new enrollment has no deadline until you set one. To retire the machine, preserve and verify work while the guest is reachable, then follow the permanent removal procedure. Expiration never approves deletion.

### Update or reinstall Codex on a standalone guest

This manager procedure supports the standalone Linux installation created by RAW. Choose a stable, exact numeric version in the form `X.Y.Z`. The same version performs a clean reinstall. The previous package remains available for rollback. Keep independent backups of work and agent data before any version change.

1. Finish every turn, preserve work and disconnect the guest in the manager. Check independent Remote Control clients too. Stop the guest’s RAW user service with `systemctl --user stop raw-codex.service` in a separate guest shell. Leave SSH available.
2. Run `pnpm manager CONFIG agent-install UUID VERSION` on the manager. Check the pinned guest, resource ID and requested version before confirming. RAW checks the guest marker, hostname, inactive service and absent socket. It downloads the official installer over HTTPS, runs it as the guest user with a temporary home, verifies the release and switches the package link. The installer runs with that user’s privileges. No provider credentials are sent.
3. Check `~/.local/bin/codex --version` and `~/.local/bin/codex login status` on the guest. If a session was interrupted, inspect the selected package before trying anything else. The manager leaves the guest disconnected. Repeat enrollment with the trusted proof, open a fresh conversation and verify any mobile pairing separately.
4. For rollback, keep the service inactive and the machine disconnected. Use `pnpm manager CONFIG agent-rollback UUID PREVIOUS_VERSION` and repeat verification. This switches only the package. It cannot undo changes to session data or configuration. If the installation layout has changed or the prior release is missing, inspect it directly before recovery.

### Offline Proxmox VM snapshots

These commands apply only to standalone Proxmox guests enrolled by this manager. They use Proxmox disk snapshots on supported storage. They exclude RAM and cannot recover a lost storage pool. The manager checks the pinned inventory, original endpoint, VM ID, network identity, disks, pending changes, snapshot capability and capacity. Guests with extra devices, foreign snapshots or an unsupported disk layout require manual review.

1. Save work, pause writers, verify an independent backup and arrange a maintenance window. Stop the guest through reviewed power controls and resolve the shutdown. Disconnect the guest from RAW. Keep it offline throughout the procedure.
2. Run `pnpm manager CONFIG snapshot-list UUID`. Check the node, storage headroom, guest disks and snapshot inventory in Proxmox. Keep any other operator or automation from changing the guest.
3. Run `pnpm manager CONFIG snapshot-create UUID`. Review the target and confirm in the terminal. The manager generates a unique name. Wait for the provider task to finish. Inspect its outcome and run `pnpm manager CONFIG snapshot-resolve UUID` to record success. Keep the name for future recovery.
4. **Restoring replaces current disk contents.** First create and resolve another snapshot of the current stopped guest. Within 15 minutes run `pnpm manager CONFIG snapshot-restore UUID NAME`, using the older target name. Verify the target, latest recovery point and backup before confirming. The manager rejects changed guest configurations and RAM snapshots. Check the rollback task and resolve it as above. Repeating a restore requires a fresh recovery point.
5. Inspect the guest before reconnecting it. Restoring can revive credentials, jobs and network settings. Use the Proxmox console for a controlled start, verify the SSH identity independently and repeat enrollment. Check agent sign-in and mobile pairing separately.

If the connection drops, inspect `snapshot-list`, the Proxmox task history, disk state and current snapshot parent. Never resubmit an uncertain operation. A known receipt requires a completed task with the matching outcome. Without a receipt, verify the outcome independently before confirming. Use `snapshot-failed UUID` only for a confirmed failure with unchanged inventory and parent. Unresolved operations block enrollment, power and deletion. The manager never prunes snapshots. Removing them outside RAW changes the reviewed inventory and can block further snapshot operations.

### Resize Proxmox CPU and RAM

Only the standalone manager can resize its own enrolled Proxmox guests. The guest must be running, disconnected from RAW and free of snapshots, pending changes and outstanding power operations. Schedule downtime. The provider may restart the VM. Save work, stop writers and verify an independent recovery copy before proceeding. Check both node capacity and the guest workload, especially when reducing RAM.

1. Run `pnpm manager CONFIG resize UUID CORES RAM_GIB` with the desired totals. For example, use `resize UUID 4 8` for four cores and 8 GiB. Confirm the reviewed node, VM ID and old and new allocations at the manager terminal.
2. The manager uses the original local Terraform state and pinned module, preserving deletion protection. Only an in-place CPU and dedicated memory update is allowed. Drift, replacements, disk and network changes, unknown values and insufficient capacity block the operation. The original request and creation approval remain intact.
3. Inspect Proxmox tasks, VM health and the actual allocation. Run `pnpm manager CONFIG resize-resolve UUID` after success. The manager requires the original state lineage, an advanced serial and matching live resources before updating its variables and publishing the current allocation. Repeat verified enrollment to reconnect.
4. For a confirmed failure with the original resources intact, use `pnpm manager CONFIG resize-failed UUID`. Neither resolution command submits a provider operation. After any interruption, preserve the original state and any private `.resize-*` scratch directory separately, including any emergency state file. Never retry an uncertain apply. Investigate partial results before reconciliation.
