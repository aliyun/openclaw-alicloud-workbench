#!/usr/bin/env node
import { spawnSync } from "node:child_process";

function die(msg, code = 1) {
  // eslint-disable-next-line no-console
  console.error(msg);
  process.exit(code);
}

function usage() {
  return `Usage:
  npx -y openclaw-alicloud-workbench@latest install --appId <bot-...> --token <t-...> [--serverUrl <url>] [--registry <npmRegistry>] [--no-restart]

Examples:
  # Default serverUrl: https://ecs-workbench.aliyun.com/
  npx -y openclaw-alicloud-workbench@latest install --appId bot-xxx --token t-xxx
  # Custom environment:
  npx -y openclaw-alicloud-workbench@latest install --serverUrl https://workbench.example.com/ --appId bot-xxx --token t-xxx
`;
}

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq !== -1) {
      flags.set(a.slice(2, eq), a.slice(eq + 1));
      continue;
    }
    const key = a.slice(2);
    if (key === "no-restart") {
      flags.set("restart", "false");
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags.set(key, "true");
      continue;
    }
    flags.set(key, next);
    i++;
  }

  return { positional, flags };
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.error) throw r.error;
  if (typeof r.status === "number" && r.status !== 0) {
    const full = [cmd, ...args].join(" ");
    die(`Command failed (${r.status}): ${full}`, r.status || 1);
  }
}

function ensureOpenClaw() {
  const r = spawnSync("openclaw", ["--version"], { stdio: "ignore" });
  if (r.error) {
    die(
      [
        "Cannot find `openclaw` in PATH.",
        "Please install OpenClaw and ensure the `openclaw` command is available, then retry.",
      ].join("\n"),
    );
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
    // eslint-disable-next-line no-console
    console.log(usage());
    process.exit(0);
  }

  const { positional, flags } = parseArgs(argv);
  const sub = positional[0];
  if (sub !== "install") {
    die(`Unknown command: ${sub}\n\n${usage()}`);
  }

  const defaultServerUrl = "https://ecs-workbench.aliyun.com/";
  const serverUrlRaw = flags.get("serverUrl") || flags.get("serverurl") || defaultServerUrl;
  const appId = flags.get("appId") || flags.get("appid") || "";
  const token = flags.get("token") || "";
  const registry = flags.get("registry") || "https://registry.npmjs.org";
  const restart = (flags.get("restart") || "true") !== "false";

  if (!appId || !token) {
    die(`Missing required flags.\n\n${usage()}`);
  }

  ensureOpenClaw();

  const serverUrl = serverUrlRaw.endsWith("/") ? serverUrlRaw : `${serverUrlRaw}/`;

  // 1) Install the OpenClaw plugin from registry (npx downloads to a temp cache; OpenClaw needs it installed).
  run("openclaw", [
    "plugins",
    "install",
    "openclaw-alicloud-workbench",
    `--registry=${registry}`,
  ]);

  // 2) Configure the channel.
  run("openclaw", ["config", "set", "channels.alicloud-workbench.enabled", "true"]);
  run("openclaw", ["config", "set", "channels.alicloud-workbench.serverUrl", serverUrl]);
  run("openclaw", ["config", "set", "channels.alicloud-workbench.appId", appId]);
  run("openclaw", ["config", "set", "channels.alicloud-workbench.token", token]);

  // 3) Restart gateway so the new plugin/config takes effect.
  if (restart) {
    run("openclaw", ["gateway", "restart"]);
  }
}

main().catch((e) => {
  die(e?.stack || String(e));
});
