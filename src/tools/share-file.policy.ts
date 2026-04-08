import * as fs from "fs";
import * as path from "path";

export type ShareFilePolicyConfig = {
  allowPaths: string[];
  denyPaths: string[];
  maxBytes: number;
};

function normalizePath(p: string) {
  return path.resolve(p);
}

function normalizeRoot(p: string) {
  // For roots, resolve symlinks if possible so `startsWith` checks behave.
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p);
  } catch {
    return normalizePath(p);
  }
}

function isWithin(root: string, filePath: string) {
  const rel = path.relative(root, filePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function validateShareFilePath(params: {
  filePath: string;
  policy: ShareFilePolicyConfig;
}): { ok: true; resolvedPath: string; size: number; fileName: string } | { ok: false; error: string } {
  const raw = params.filePath.trim();
  if (!raw) {
    return { ok: false, error: "file path is required" };
  }
  if (!path.isAbsolute(raw)) {
    return { ok: false, error: "file path must be absolute" };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(raw);
  } catch {
    return { ok: false, error: `file not found: ${raw}` };
  }
  if (!stat.isFile()) {
    return { ok: false, error: `not a file: ${raw}` };
  }
  if (stat.size > params.policy.maxBytes) {
    return {
      ok: false,
      error: `file too large (${stat.size} bytes, max ${params.policy.maxBytes})`,
    };
  }

  let real: string;
  try {
    real = fs.realpathSync.native ? fs.realpathSync.native(raw) : fs.realpathSync(raw);
  } catch {
    real = normalizePath(raw);
  }

  const allowRoots = params.policy.allowPaths.map(normalizeRoot).filter(Boolean);
  if (allowRoots.length === 0) {
    return {
      ok: false,
      error: "share-file is not allowed: configure channels.alicloud-workbench.shareFile.allowPaths",
    };
  }

  const deniedRoots = params.policy.denyPaths.map(normalizeRoot).filter(Boolean);
  for (const deny of deniedRoots) {
    if (isWithin(deny, real)) {
      return { ok: false, error: `file path is denied by policy: ${raw}` };
    }
  }

  const allowed = allowRoots.some((root) => isWithin(root, real));
  if (!allowed) {
    return { ok: false, error: `file path is not within allowPaths: ${raw}` };
  }

  return {
    ok: true,
    resolvedPath: real,
    size: stat.size,
    fileName: path.basename(real),
  };
}

