import type { PluginRuntime } from "openclaw/plugin-sdk/core";

// Keep this plugin compatible with older OpenClaw builds that do not export
// `openclaw/plugin-sdk/compat` helpers (e.g. 2026.2.24).
let runtime: PluginRuntime | null = null;

export function setAlicloudWorkbenchRuntime(rt: PluginRuntime) {
  runtime = rt;
}

export function getAlicloudWorkbenchRuntime(): PluginRuntime {
  if (!runtime) {
    throw new Error("Alicloud Workbench runtime not initialized");
  }
  return runtime;
}
