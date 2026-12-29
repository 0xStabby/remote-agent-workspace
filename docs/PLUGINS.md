# Optional plugins

The base distribution contains empty registries. Plugins run as trusted application code in the browser and on the server. Review the code before building. There is no runtime code download or sandbox.

Place local sources under `plugins/<id>/`. Choose a lowercase ID beginning with a letter and containing only letters, digits and hyphens.

- `client.ts` default-exports an object satisfying `Omit<ClientPlugin,'id'>` from `src/lib/plugins.ts`. It may contribute navigation actions, an overlay or a widget. Use a stable widget kind such as `plugin:example` so saved layouts can reopen after reinstalls.
- `server.ts` default-exports a synchronous `Register` function from `server/plugins.ts`. Register routes under a unique authenticated `/api/` prefix. Validate every payload. Never log transcript content or credentials.

Run `node scripts/select-plugins.mjs example` with the desired directory names, then rebuild. Run `node scripts/select-plugins.mjs --none` to restore the empty registries. Use a fresh output directory when switching distributions. The selector rewrites both tracked registries.

The server configuration can disable compiled plugins. An omitted list enables the compiled set. An empty list disables every plugin. A disabled plugin can still be present in the browser bundle, so exclude its source and rebuild whenever distribution matters.

## Build-time site integration

A private installation can provide one trusted integration for the whole build. In a clean staging directory, put its sources in `plugins/example-site/` and run `node scripts/select-plugins.mjs --site=example-site example` to compile it alongside the ordinary `example` plugin. Omit the trailing plugin name to build just the site integration.

The two default exports implement `ClientSite` and `ServerSite`. The client can supply a support menu and model details. The server can declare HTTPS aliases for a primary origin, customize thread options and provide previews for selected URLs. Each alias uses its own passkey relying party and origin checks. Keep private values out of browser code.

Site code applies to the entire build, including before sign-in. The runtime plugin list does not disable it. Review it like application code. Rebuild with `--none` and clean output to remove it.
