import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";

import { registerAlicloudWorkbenchShareFileTool } from "./share-file.js";

export function registerAlicloudWorkbenchTools(api: OpenClawPluginApi) {
  registerAlicloudWorkbenchShareFileTool(api);
}
