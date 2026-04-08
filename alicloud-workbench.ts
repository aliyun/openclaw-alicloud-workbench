// Entrypoint shim for OpenClaw plugin discovery.
//
// When `plugins.load.paths` points at a *file*, OpenClaw derives `idHint` from the
// basename. Naming this file `alicloud-workbench.ts` keeps the hint aligned with
// `openclaw.plugin.json`'s `id: "alicloud-workbench"` and avoids the
// "plugin id mismatch (manifest uses ..., entry hints ...)" warning.
// Note: we keep the import extension as `.js` so the compiled ESM output works
// without a TS loader.
export { default } from "./index.js";
