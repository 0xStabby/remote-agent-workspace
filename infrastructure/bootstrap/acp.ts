// Install only in a fresh guest's unprivileged home. Preserve existing user tools and logins.
export const hermesCommit = 'a223631c1d15aa3224aebdb64eb627aaaf1b00c9';
const base = `#!/bin/sh
set -eu
umask 077
test "$(uname -m)" = x86_64
mkdir -p "$HOME/Repos" "$HOME/.local/share/raw"
cd "$HOME/.local/share/raw"
`;
export const claudeInstall =
  base +
  `mkdir -p claude
cd claude
if [ ! -f .ready ]; then
  npm install --prefix "$PWD" --ignore-scripts --include=optional --no-audit --no-fund node-linux-x64@24.18.0 @agentclientprotocol/claude-agent-acp@0.119.2
  test -x node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude
  node_modules/node-linux-x64/bin/node -e "require('node:fs').accessSync('node_modules/.bin/claude-agent-acp')"
  printf '%s\\n' '#!/bin/sh' 'cd "$HOME/Repos"' 'root="$HOME/.local/share/raw/claude/node_modules"' 'exec "$root/node-linux-x64/bin/node" "$root/.bin/claude-agent-acp" "$@"' >launch
  chmod 700 launch
  touch .ready
fi
test -x launch
test -x node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude
`;
export const hermesInstall =
  base +
  `mkdir -p hermes
cd hermes
if [ ! -f .ready ]; then
  fetch(){
    curl --proto '=https' --proto-redir '=https' -fsSL --max-time 360 "$1" -o "$2"
    printf '%s  %s\\n' "$3" "$2" | sha256sum -c -
  }
  fetch 'https://files.pythonhosted.org/packages/82/2e/71128f4d8235d7d82560f0c9ab305f26880a2122e4402f464dff7aae14f1/uv-0.14.0-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl' uv.whl db600d1278ae358b79cad74f956e1e147a9d234303dbf67c2749bb9f0446bb66
  python3 -c 'import zipfile;z=zipfile.ZipFile("uv.whl");open("uv","wb").write(z.read(next(p for p in z.namelist() if p.endswith("/uv"))))'
  chmod 700 uv
  fetch https://codeload.github.com/NousResearch/hermes-agent/tar.gz/${hermesCommit} source.tgz 78164eb4fac68719db4d984353205949c78dd3c24a739b49a0b684d89e6a816b
  mkdir -p source
  tar -xzf source.tgz --strip-components=1 --no-same-owner -C source
  (cd source && ../uv sync --frozen --python 3.14 --no-dev --extra acp)
  rm source.tgz uv.whl
  source/.venv/bin/hermes acp --check
  echo '${hermesCommit}' > .raw-commit
  touch .ready
fi
test -x source/.venv/bin/hermes
`;
export const acpPaths = {
  claude: '/.local/share/raw/claude/launch',
  hermes: '/.local/share/raw/hermes/source/.venv/bin/hermes',
};
export const loginChecks = {
  claude:
    '"$HOME/.local/share/raw/claude/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude" auth status',
  hermes: `cd "$HOME/.local/share/raw/hermes/source" && .venv/bin/python -c 'from acp_adapter.auth import detect_provider;raise SystemExit(0 if detect_provider() else 1)'`,
};
