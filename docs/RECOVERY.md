[← Remote Agent Workspace](../README.md)

# Back up and restore RAW

Keep an encrypted copy on storage that survives loss of the workspace machine. Store its recovery key separately. A copy on the same VM can help reverse an accidental edit, but disappears with the disk. Backup scheduling is optional. Test restoration before relying on a schedule.

## What to save

| Component               | Files and records                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace               | Record the release or commit, startup directory, service identity and launch settings. Save `config.local.json` or the file named by `WORKSPACE_CONFIG`, the complete configured `dataDir` (normally `.data`), external catalogues and plugin data. The database contains authentication state, workspace settings and SSH registrations. |
| Connections             | Save the SSH config, pinned host keys, service account identities, allowed project roots and the locations of external inventories. Protect private keys separately with access limited to the original operators. Record the original HTTPS origin, proxy configuration and certificate recovery procedure.                              |
| Each standalone manager | Save the private account JSON, guest templates, custom setup files and referenced images. Include its complete queue with hidden binding marker, requests, status, host inventory and key pins. Take the manager snapshot below for journals, declarations, Terraform inputs, lockfiles, plans and state.                                 |
| External managers       | Follow the external operator's own procedure for declarations, state backend, credentials and locking. Keep one authoritative writer per resource.                                                                                                                                                                                        |
| Guests and projects     | Back up disks or application data, repositories including unpushed work, agent history and project attachments on each host. Terraform state describes resources and cannot restore their contents. Never duplicate a running guest's network or login identity.                                                                          |

## Take a consistent copy

1. Arrange an independent shell for recovery. Pause new requests and stop workspace writers during a maintenance window. Let active provisioning finish. If an apply was interrupted, preserve its files and mark it for investigation.
2. Copy the workspace files with ownership, permissions and hidden files intact. SQLite uses a write-ahead log. Save the whole stopped data directory together, including any `workspace.sqlite-wal` and `workspace.sqlite-shm` files. A live copy of the main database alone can lose committed writes.
3. For each standalone manager, use its operator account. Choose an unused destination outside the checkout and state tree on protected storage. The parent must be private. Copy the matching queue and settings before allowing more requests.

   ```bash
   umask 077
   config="$HOME/.config/raw/lab.json"
   destination="/mnt/encrypted/raw/$(date -u +%Y%m%dT%H%M%SZ)"
   mkdir -p -m 700 "$destination"
   pnpm manager "$config" backup "$destination/manager"
   ```

4. Verify the copy and its encryption before transferring it off the machine. The manager writes plaintext and checksums. Protect the manifest against tampering as well. Record the snapshot time, release, instance and last known provider resource IDs privately. Resume normal service.

## Restore after a loss

1. Keep the old writer offline. Restore the matching release, configuration, directory structure, ownership and service accounts. Start with outbound provisioning blocked. Never run Terraform in a backup directory.
2. Restore the workspace data as a unit into an empty location. On a disposable restored copy, run the following from the startup directory. Set `RAW_DATA` to the restored data path if it differs.

   ```bash
   node --input-type=module <<'JS'
   import { DatabaseSync } from 'node:sqlite';
   import { join } from 'node:path';
   const db = new DatabaseSync(join(process.env.RAW_DATA || '.data', 'workspace.sqlite'), { readOnly: true });
   const rows = db.prepare('PRAGMA integrity_check').all();
   db.close();
   if (rows.length !== 1 || rows[0].integrity_check !== 'ok') throw Error('SQLite integrity check failed');
   console.log('Workspace database passed integrity check');
   JS
   ```

3. For standalone machines restore the original queue, group membership, account JSON, identities and trust files. As the manager, use the same `config` and restored `destination` paths. The destination instance must be empty.

   ```bash
   pnpm manager "$config" restore "$destination/manager"
   pnpm manager "$config" list
   ```

4. Compare each journal and state lineage, serial and resource ID with provider records. Check for newer resources missing from the backup. Restored queued, reviewed and in-progress operations enter `check`. Inspect [interrupted operations](PROVISIONING.md#recovery) before enabling any writes. If state is incomplete or the provider reports a difference, leave the operation stopped. Never replay a saved purchase.
5. Verify host keys independently. Reconnect through the original trusted origin. Check sign-in, projects, history, files and a test conversation before reopening access. Review restored sessions, passkeys and recovery codes, which can reflect older permissions. If the original host was compromised, revoke exposed credentials and establish new trust before reconnecting.

For a drill, use an isolated copy with disposable credentials, no route to production providers or guests and no active network enrollment. Verify the database and queue offline. Keep the production manager as the only active writer.

## Preserve work from a managed guest

A manager snapshot saves infrastructure records. Use these separate commands for files under the registered user's `~/Repos` on a standalone managed guest. The guest must still be reachable with its original pinned SSH identity. No VM or provider action is performed.

1. Save editors, pause agents and builds, stop writers and resolve pending power operations. The manager holds the account lock during capture and comparison. Avoid running them around another guest’s scheduled shutdown.
2. Choose a new absolute directory under a manager-owned, mode 0700 parent on encrypted storage outside the checkout, state and queue. The archive is **plaintext**. It includes hidden files, local Git history, ignored files, untracked work and possibly credentials. Protect the manifest and record the returned SHA-256 separately.
3. Run the following with the original request UUID. Use a different new recovery folder for every rehearsal.

   ```bash
   pnpm manager CONFIG work-save UUID /mnt/encrypted/private/copy
   pnpm manager CONFIG work-verify UUID /mnt/encrypted/private/copy
   pnpm manager CONFIG work-restore UUID /mnt/encrypted/private/copy /mnt/encrypted/private/rehearsal
   pnpm manager CONFIG work-check UUID /mnt/encrypted/private/copy
   ```

Save streams a GNU tar archive over SSH, validates the stored copy and compares a second guest read. Check compares the archived bytes against the current guest. Any change requires a fresh save. Verify and restore operate offline with the matching account configuration, even without the original queue. The manager requires Python 3 and the guest requires Python 3 and GNU tar. Each transfer has a 30-minute limit. Allow space for the uncompressed archive and a separate recovery copy. The archive limit is 64 GiB with a 1 GiB free-space reserve at startup.

Inspect the restored files before opening a project or running Git commands. Treat code, hooks and repository configuration as untrusted. Restore uses private permissions, keeps executable flags and internal relative links, and copies hard-linked files independently. It does not recreate ownership, ACLs or timestamps. Internal linked worktrees may need `git worktree repair` after relocation. External worktrees, alternate object stores, nested mounts, special files and unsafe links can prevent capture. Preserve them separately.

Check for work outside `~/Repos`, remote-only objects in partial clones, agent history, databases and unsaved buffers separately. A successful comparison covers the two reads only. Keep an independent off-machine copy and verify recovery before considering guest removal. These commands never authorize deletion.

### Interrupted removal

Freeze further operations for the affected guest. Preserve the private journal, original Terraform state, previous state backup and any `.removal-*` directory under the request UUID. These may contain credentials. Protect them separately because manager backups omit scratch directories. The review uses the original state through a local backend. Only the temporary configuration has deletion protection lifted.

Check the provider task log and every reviewed resource ID against the manager record. If a write failed, preserve any `errored.tfstate` and reconcile with the authoritative state under the account lock before proceeding. Never run Terraform in a recovery copy or a leftover review directory. A partial deletion, unchanged serial or mismatched lineage requires manual investigation. Do not edit the journal to force a retry.

Once deletion is independently verified and the original state is empty with an advanced serial, use `destroy-confirm` as described in [provisioning](PROVISIONING.md#permanently-remove-a-standalone-managed-guest). If local cleanup was interrupted after confirmation, repeat only this confirmation. It cannot issue provider commands. Retain the off-machine project copy and audit record per your retention policy.
