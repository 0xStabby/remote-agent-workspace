# Machines

Open **Machines** in the sidebar to see registered SSH hosts, connection states and project counts. Select **Add project** on an online host to open the existing project picker. No infrastructure provider is required.

## Request and connect a machine

Choose **Request server** to review a configuration before submitting it. The operator can set up a [standalone manager](PROVISIONING.md) or connect an existing provisioning service.

<table>
<tr><th>Choose resources</th><th>Track enrollment</th></tr>
<tr>
<td width="50%" valign="top"><img src="screenshots/new-machine.png" alt="New Proxmox server request with adjustable CPU, memory, disk and boot settings"></td>
<td width="50%" valign="top">

<img src="screenshots/enrollment.png" alt="Server request verifying the agent connection, with a dedicated machine already online">

In this example, **trail-search** is waiting for the manager to verify the agent. The existing **Studio** guest is ready for a project. Mobile pairing has its own status.

</td>
</tr>
</table>

If your operator has [published Proxmox configurations](PROVISIONING.md#offer-configuration-choices-in-machines), select a reserved machine name and configuration. Check the VM ID, image, network, storage, extra disks and guest permissions before submitting. You can adjust the CPU, RAM, primary disk and startup settings independently. The manager checks availability during review and again at approval.

The screenshots use sample data. Closing the dialog leaves submitted requests in the queue. If a request says **Check manager before retrying**, inspect the [recovery procedure](PROVISIONING.md#recovery) before submitting another one.

## Optional server requests

A trusted administrator may set the absolute `machineQueue` path in the server configuration. Leave it unset to disable requests. The installation must create two directories beneath it.

- `requests/` is writable by the workspace service. Use a setgid directory and a dedicated review group. Files are published atomically with mode 0640.
- `status/` is writable only by the manager and readable by the workspace. Do not give the web service management credentials or permission to run Terraform.

Select **Request server** and a provider. The workspace queues the request for external manager review. Submitting the form never applies a Terraform plan.

- **Proxmox** starts with the medium preset. Change the preset or edit individual CPU, memory and disk fields. Choose whether to start on host boot. The guest starts on creation either way. The external manager chooses the slot.
- **Vultr** lists standard Cloud Compute plans with at least 2 GB of memory. Opening this option requests public region and plan metadata from the Vultr API through the backend. No provider key or workspace data is sent. Prices are monthly USD list prices, including regional overrides, before tax or add-ons. The external manager should recheck availability and price before approval and again before applying. Capacity is not guaranteed until creation.

With an optional [AWS EC2](PROVISIONING.md#aws-ec2) or [Hetzner Cloud or DigitalOcean manager](PROVISIONING.md#hetzner-cloud-and-digitalocean), choose a published region and plan. Review the image, resources, currency, hourly rate and monthly estimate. Expired offers require a manager refresh.

With a shared `machineQueue`, RAW presents Proxmox and Vultr separately and reads the inventory once. Existing clients can omit the instance ID. The manager keeps its original request files, SSH host IDs, trust records and Terraform state.

The file contract is one UTF-8 JSON object per UUID. Each request contains id, name, created (Unix milliseconds) and the provider-specific fields in src/lib/machines.ts. Legacy size-only requests remain valid. The manager publishes a phase and optional numeric vmid. After verifying Vultr guests the manager publishes SSH destinations to status/cloud-hosts.json using the trusted host inventory schema. Keep that directory manager-controlled. The dialog refreshes every ten seconds. A missing status means queued. A check status requires inspection, never automatic resubmission.

## Access and limitations

Use the [standalone provisioning manager](PROVISIONING.md) or an existing external manager. It must install the agent, arrange network access, verify SSH host keys and publish the inventory. Account sign-in and any mobile pairing are separate steps. The dashboard distinguishes provisioning from live connectivity. Use existing Codex session controls for full access on a trusted VM. A VM does not itself restrict its network, mounted secrets, administrative accounts or other reachable machines. Keep the management host out of untrusted agent sessions.

This release supports creation requests only. It does not delete, resize, snapshot or restart guests. Closing the panel does not cancel submitted requests.

## Multiple accounts and clusters

Use `machineProviders` in place of the shared `machineQueue` when accounts have separate managers. Each entry needs a stable ID and a distinct absolute queue directory. For example, merge this fragment into the server configuration.

```json
{
  "machineProviders": [
    { "id": "east", "label": "East cluster", "provider": "proxmox", "queue": "/srv/queues/east" },
    { "id": "west", "label": "West cluster", "provider": "proxmox", "queue": "/srv/queues/west" },
    { "id": "cloud", "label": "Cloud team", "provider": "vultr", "queue": "/srv/queues/cloud" }
  ]
}
```

Create the two subdirectories described above for each entry. Use separate directories on disk, including when using symbolic links. Each manager must independently validate the provider and fields for its own queue. The browser submits an instance ID. RAW chooses the configured queue and keeps the original request file format. Each queue can publish `status/cloud-hosts.json`. VM numbers are scoped to a cluster. Host IDs and SSH targets must remain unique across the workspace. A broken queue blocks new requests until the manager can check for duplicates.

## Connect a preconfigured SSH host

An administrator can offer a host for registration without enabling provisioning. Verify its SSH fingerprint through a trusted channel and put the verified key in a known_hosts file readable by the RAW service. Use an ordinary login with access to the running agent socket. Add the following field alongside `hosts` and restart RAW.

```json
{
  "sshCandidates": [
    {
      "id": "devbox",
      "name": "Development machine",
      "target": "dev@devbox.example.org",
      "identity": "/etc/raw/ssh/devbox",
      "knownHosts": "/etc/raw/ssh/known_hosts",
      "harness": "codex",
      "codex": "/home/dev/.local/bin/codex",
      "socket": "/home/dev/.codex/app-server-control/app-server-control.sock",
      "roots": ["/home/dev/projects", "/home/dev/sandbox"]
    }
  ]
}
```

In **Machines → Connect existing SSH host**, select the machine and agent, choose a project root and press **Verify and connect**. RAW checks SSH host identity and initializes an agent connection before saving the selection. The selected root controls project discovery. The remote account and agent permissions determine filesystem access. The administrator retains control of the destination, keys, allowed roots and agent. To withdraw access, remove the candidate and restart the workspace. This leaves the remote machine untouched.

## Check a Linux host

Expand **Resources** under a registered host. RAW reads CPU activity, available RAM, swap, uptime and free space on the filesystem containing the first configured project root. These are guest measurements. Check the physical storage pool separately before creating a VM.

The panel uses the existing SSH identity and Python 3. It samples when opened and every 15 seconds while open and the tab is visible. The CPU chart retains up to 40 readings in the tab. Close the panel to clear the chart and stop polling. Failed checks leave the last reading marked with its sample time. The server shares simultaneous requests and caches a result for five seconds.

Vultr requests show the original base estimate. See [the operator cost report](PROVISIONING.md#vultr-cost-report) for current rates and invoices.

## Power requests

After a standalone operator [enables power controls](PROVISIONING.md#reviewed-power-controls), open **Machines → Server requests**. Check the machine name, provider and observation time. Select **Start**, **Stop** or **Restart**, then confirm the request. Save work before requesting a stop or restart.

The operator must approve each operation. You can close the dialog while it waits. A request awaiting verification stays locked until the operator checks the result. A stopped cloud instance can still incur charges. Power controls do not remove a machine or its storage. SSH-only connections and shared external queues have no power controls.

## Clone a repository

On an online Linux host, select **Clone repository**. Paste an HTTPS URL for a public repository or a Git SSH URL such as `git@github.com:owner/project.git`. Choose a configured root and a new folder. **Clone and add** registers the checkout as a project. Choose **New conversation** to open a chat there.

Git runs on the selected machine. For private repositories, set up its SSH key and verify the Git server’s host key there first. RAW rejects embedded passwords, tokens, URL parameters and local paths. The clone ignores global and system Git configuration, disables redirects and hooks, and skips submodules. Use the machine’s terminal for custom transports, Git LFS setup or clones that need more than 90 seconds.

By default, the allowed Git hosts are github.com, gitlab.com, bitbucket.org and codeberg.org. Set the top-level `cloneHosts` configuration to a replacement list such as `["github.com", "git.example.org"]`, or to `[]` to disable cloning. Restart RAW after changing the list.

Closing Machines does not cancel the operation. Check the project list and destination after a lost connection. An existing folder is never replaced. Use **Add project** if the checkout succeeded but registration was interrupted.
