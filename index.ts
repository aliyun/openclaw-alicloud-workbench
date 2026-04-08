import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk/core";
import { alicloudWorkbenchPlugin } from "./src/channel.js";
import { setAlicloudWorkbenchRuntime } from "./src/runtime.js";
import { registerAlicloudWorkbenchTools } from "./src/tools/index.js";

const plugin = {
  id: "alicloud-workbench",
  name: "Alicloud ECS Workbench",
  description: "Alicloud ECS Workbench relay channel plugin",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    setAlicloudWorkbenchRuntime(api.runtime);
    api.registerChannel({ plugin: alicloudWorkbenchPlugin });
    registerAlicloudWorkbenchTools(api);
  },
};

export default plugin;
