# Harness adapters

A host selects one bundled adapter with the optional `"harness": "codex"` field. Codex is the default. The experimental `claude` and `hermes` adapters speak ACP v1 over SSH stdio. [Host setup and limitations](../../docs/SETUP.md#claude-code-and-hermes) cover all three harnesses.

The registry in `index.ts` resolves a host when it is added, including hosts discovered from inventory. A configuration value can select a registered ID only. Each connection owns its lifecycle, pending requests and reconnect epoch. Host summaries expose the adapter ID and its supported operations.

## Adding an adapter

1. Implement `HarnessAdapter` and `HarnessConnection` from `types.ts`. Register the factory in `index.ts`. Extend the host schema with any transport settings the implementation needs. Keep secrets out of browser state.
2. Translate workspace operations to the harness API. The first version uses the existing Codex-shaped session, turn, item, event and approval payloads. Normalize results before passing them to the workspace. Keep provider-specific history lookups inside the adapter.
3. Reject unsupported operations before sending a request. Preserve permission choices, reject stale approvals and keep pending questions separate per host. Never retry a mutation after an uncertain result. Only raise `NoActiveTurn` when the harness explicitly rejected steering without accepting the message.
4. Test host selection, event delivery, session creation, reconnects, approvals and failures. Use synthetic hosts and a mock transport. Check the corresponding browser flows before enabling the adapter.

Workspace plugins use the same operations. Installing a CLI or enabling a plugin does not register an adapter.
