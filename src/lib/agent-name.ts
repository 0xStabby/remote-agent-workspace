export function agentName(harness = 'codex') {
  switch (harness) {
    case 'claude':
      return 'Claude Code';
    case 'hermes':
      return 'Hermes';
    case 'codex':
      return 'Codex';
    default:
      return harness;
  }
}
