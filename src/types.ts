import type { AlicloudWorkbenchAccountConfig } from "./config.js";

export type ResolvedAlicloudWorkbenchAccount = {
  accountId: string;
  enabled: boolean;
  config: AlicloudWorkbenchAccountConfig;
};

