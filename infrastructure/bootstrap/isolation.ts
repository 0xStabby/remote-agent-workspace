// Generated only for new guests. Never install this policy on the operator host.
export const requirements = 'allowed_sandbox_modes = ["workspace-write", "read-only"]\n';

export function firewall(user: string) {
  return `table inet raw_guest {
 chain output {
  type filter hook output priority filter; policy accept;
  meta skuid != "${user}" return
  ct direction reply ct state established return
  ip daddr 127.0.0.53 udp dport 53 return
  ip daddr 127.0.0.53 tcp dport 53 return
  meta nfproto ipv6 reject
  ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3 } reject
  tcp dport { 80, 443 } return
  reject
 }
}
`;
}

export const guardUnit = `[Unit]
Description=RAW dedicated guest egress
After=nftables.service
Before=ssh.service systemd-user-sessions.service
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/raw-isolation
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
`;

export const dependency = `[Unit]
Requires=raw-isolation.service
After=raw-isolation.service
`;

export const mountCheck =
  '$1 ~ /^(9p|virtiofs|nfs[0-9]*|cifs|smb3|ceph|fuseblk|fuse([.].*)?|vboxsf)$/ || ($2 ~ /^\\/home(\\/|$)/) {exit 1}';

export function guard(user: string) {
  return `#!/bin/sh
set -eu
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
if [ "$#" = 0 ]; then
  nft -f /etc/raw-guest.nft
  nft -n list table inet raw_guest > /run/raw-guest.rules
  exit 0
fi
test "$#" = 1 && test "$1" = check || exit 1
systemctl is-active --quiet raw-isolation.service
nft -n list table inet raw_guest | cmp - /run/raw-guest.rules
test "$(id -u ${user})" -ge 1000
test "$(id -G ${user})" = "$(id -g ${user})"
test ! -e /etc/sudoers.d/raw-network
sshd -T | grep -qx 'disableforwarding yes'
test ! -e /run/docker.sock
test ! -e /run/containerd/containerd.sock
test ! -e /run/podman/podman.sock
findmnt -rn -o FSTYPE,TARGET,FSROOT > /run/raw-guest.mounts
awk '${mountCheck}' /run/raw-guest.mounts
`;
}
