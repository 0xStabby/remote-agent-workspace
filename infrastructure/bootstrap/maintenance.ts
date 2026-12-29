export const maintenance = String.raw`set -eu
umask 077
test "$(cat /etc/raw-request)" = "$1"
test "$(hostname -s)" = "$2"
test -f /etc/raw-bootstrap-complete
root="$HOME/.codex/packages/standalone"
link="$root/current"
bin="$HOME/.local/bin/codex"
test "$(readlink "$bin")" = "$link/bin/codex"
test "$(realpath "$root")" = "$root"
test "$(realpath "$root/releases")" = "$root/releases"
exec 9>>"$root/install.lock"
flock -n 9
old=$(readlink -f "$link")
test "$(dirname "$old")" = "$root/releases"
test -d "$old"
test -L "$link"
idle(){
  test "$(systemctl --user show raw-codex.service -p ActiveState --value)" = inactive
  test ! -S "$HOME/.codex/app-server-control/app-server-control.sock"
  test "$(readlink -f "$link")" = "$old"
  test "$(readlink "$bin")" = "$link/bin/codex"
}
idle
fingerprint=$(printf '%s' "$old" | sha256sum | cut -d' ' -f1)
if [ "$3" = inspect ]; then
  printf '%s\n' "$fingerprint"
  exit 0
fi
test "$fingerprint" = "$5"
stage=$(mktemp -d "$root/.raw-stage.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
if [ "$3" = agent-install ]; then
  curl -fsSL --proto '=https' --proto-redir '=https' --max-time 120 https://chatgpt.com/codex/install.sh -o "$stage/install"
  mkdir "$stage/home"
  env -i PATH="/usr/local/bin:/usr/bin:/bin" HOME="$stage/home" CODEX_NON_INTERACTIVE=1 CODEX_RELEASE="$4" sh "$stage/install" </dev/null >&2
  source=$(readlink -f "$stage/home/.codex/packages/standalone/current")
  test "$(dirname "$source")" = "$stage/home/.codex/packages/standalone/releases"
  test "$("$source/bin/codex" --version)" = "codex-cli $4"
  next="$root/releases/raw-$4-$(basename "$stage")"
  test ! -e "$next"
  mv -T "$source" "$next"
else
  test "$3" = agent-rollback
  next=$(readlink -f "$root/raw-previous")
  test "$(dirname "$next")" = "$root/releases"
fi
test -d "$next" && test "$next" != "$old" || exit 1
test "$("$next/bin/codex" --version)" = "codex-cli $4"
idle
ln -s "$old" "$stage/previous"
ln -s "$next" "$stage/selected"
mv -Tf "$stage/previous" "$root/raw-previous"
mv -Tf "$stage/selected" "$link"
test "$("$bin" --version)" = "codex-cli $4"
printf 'verified\n'
`;
