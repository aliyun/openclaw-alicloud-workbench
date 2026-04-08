import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const MAX_PATH_LENGTH = 1024;

function normalizeRoot(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Keep lexical normalization only; we intentionally avoid realpath here because
  // it can be expensive for every keystroke search.
  const resolved = path.resolve(trimmed);
  if (!isSafePathString(resolved)) {
    return null;
  }
  return resolved;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  const resolved = path.resolve(candidate);
  return resolved === root || resolved.startsWith(rootWithSep);
}

function isSafePathString(value: string): boolean {
  if (!value) return false;
  if (value.length > MAX_PATH_LENGTH) return false;
  // NUL byte is always suspicious; avoid propagating it through logs/events.
  if (value.includes("\u0000")) return false;
  return true;
}

async function runLines(params: {
  cmd: string;
  args: string[];
  timeoutMs: number;
  maxStdoutBytes: number;
}): Promise<{ ok: true; lines: string[] } | { ok: false; reason: string }> {
  return await new Promise((resolve) => {
    let stdout = "";
    let stdoutBytes = 0;
    let stderr = "";

    const child = spawn(params.cmd, params.args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve({ ok: false, reason: "timeout" });
    }, params.timeoutMs);

    child.stdout.on("data", (buf: Buffer) => {
      stdoutBytes += buf.length;
      if (stdoutBytes > params.maxStdoutBytes) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        return;
      }
      stdout += buf.toString("utf8");
    });
    child.stderr.on("data", (buf: Buffer) => {
      // Keep stderr bounded too (defense-in-depth).
      if (stderr.length < 4096) {
        stderr += buf.toString("utf8");
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      const code = (err as NodeJS.ErrnoException).code;
      resolve({ ok: false, reason: code ? String(code) : "spawn-error" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (stdoutBytes > params.maxStdoutBytes) {
        resolve({ ok: false, reason: "stdout-too-large" });
        return;
      }
      if (code !== 0 && !stdout.trim()) {
        resolve({ ok: false, reason: stderr.trim() || `exit:${String(code)}` });
        return;
      }
      const lines = stdout
        .split(/\r?\n/g)
        .map((l) => l.trim())
        .filter(Boolean);
      resolve({ ok: true, lines });
    });
  });
}

export type FilesSearchItem = { path: string; kind: "file" };

export async function searchFiles(params: {
  query: string;
  limit: number;
  includeHidden: boolean;
  allowRoots: string[];
  denyRoots: string[];
  maxDepth: number;
  timeoutMs: number;
}): Promise<{ items: FilesSearchItem[]; truncated: boolean; error?: string }> {
  const allowRoots = params.allowRoots.map(normalizeRoot).filter(Boolean) as string[];
  const denyRoots = params.denyRoots.map(normalizeRoot).filter(Boolean) as string[];

  if (allowRoots.length === 0) {
    return {
      items: [],
      truncated: false,
      error: "files.search is disabled: configure channels.alicloud-workbench.filesSearch.allowRoots",
    };
  }

  const limit = Math.max(1, Math.min(params.limit, 200));
  const query = params.query.trim();

  const isDenied = (candidate: string) => denyRoots.some((deny) => isInsideRoot(deny, candidate));
  const seen = new Set<string>();
  const items: FilesSearchItem[] = [];

  const maxStdoutBytes = 1024 * 1024;

  // Prefer `fd` (fast, respects .gitignore by default). Fallback to `find`.
  // We keep patterns as fixed strings to avoid regex-like surprises.
  for (const root of allowRoots) {
    if (items.length >= limit) break;
    if (isDenied(root)) continue;

    const remaining = limit - items.length;

    const fdArgs: string[] = [];
    // pattern
    fdArgs.push(query ? query : ".");
    fdArgs.push(root);
    fdArgs.push("--type", "f");
    fdArgs.push("--absolute-path");
    fdArgs.push("--max-results", String(remaining));
    if (params.includeHidden) {
      fdArgs.push("--hidden");
    }
    // Empty query: show a shallow tree-ish sample to keep it cheap.
    if (!query) {
      fdArgs.push("--max-depth", String(Math.max(1, params.maxDepth)));
    }
    // Make query behavior predictable.
    fdArgs.push("--fixed-strings");
    fdArgs.push("--ignore-case");

    const fd = await runLines({ cmd: "fd", args: fdArgs, timeoutMs: params.timeoutMs, maxStdoutBytes });
    if (fd.ok) {
      for (const line of fd.lines) {
        if (items.length >= limit) break;
        const p = path.resolve(line);
        if (!isSafePathString(p)) continue;
        if (!isInsideRoot(root, p)) continue;
        if (isDenied(p)) continue;
        if (seen.has(p)) continue;
        seen.add(p);
        items.push({ path: p, kind: "file" });
      }
      continue;
    }

    // fd unavailable or failed: fallback to `find` with conservative filters.
    // Note: `find` patterns can be slow; we constrain depth for empty query.
    const findArgs: string[] = [root];
    if (!query) {
      findArgs.push("-maxdepth", String(Math.max(1, params.maxDepth)));
    }
    if (!params.includeHidden) {
      // Exclude dotfiles/hidden directories.
      findArgs.push("(", "-path", "*/.*", "-prune", ")", "-o");
    }
    findArgs.push("-type", "f");
    if (query) {
      // Case-insensitive name match; keeps behavior close to fd --fixed-strings.
      findArgs.push("-iname", `*${query}*`);
    }
    findArgs.push("-print");

    const found = await runLines({
      cmd: "find",
      args: findArgs,
      timeoutMs: params.timeoutMs,
      maxStdoutBytes,
    });
    if (!found.ok) {
      // If both fail, surface a small error but still let UI behave.
      // We do not throw to avoid crashing the relay loop.
      return {
        items,
        truncated: items.length >= limit,
        error: `files.search failed: ${found.reason}`,
      };
    }
    for (const line of found.lines) {
      if (items.length >= limit) break;
      const p = path.resolve(line);
      if (!isSafePathString(p)) continue;
      if (!isInsideRoot(root, p)) continue;
      if (isDenied(p)) continue;
      if (seen.has(p)) continue;
      seen.add(p);
      items.push({ path: p, kind: "file" });
    }
  }

  return { items, truncated: items.length >= limit };
}

export type FilesListDirItem = { path: string; kind: "file" | "dir" };

export async function listDir(params: {
  dir?: string;
  limit: number;
  includeHidden: boolean;
  allowRoots: string[];
  denyRoots: string[];
}): Promise<{ dir?: string; items: FilesListDirItem[]; truncated: boolean; error?: string }> {
  const allowRoots = params.allowRoots.map(normalizeRoot).filter(Boolean) as string[];
  const denyRoots = params.denyRoots.map(normalizeRoot).filter(Boolean) as string[];

  if (allowRoots.length === 0) {
    return {
      dir: params.dir,
      items: [],
      truncated: false,
      error: "files.list_dir is disabled: configure channels.alicloud-workbench.filesSearch.allowRoots",
    };
  }

  const isDenied = (candidate: string) => denyRoots.some((deny) => isInsideRoot(deny, candidate));
  const limit = Math.max(1, Math.min(params.limit, 500));

  if (!params.dir) {
    // Return roots as "dir" entries.
    const items: FilesListDirItem[] = [];
    for (const root of allowRoots) {
      if (items.length >= limit) break;
      if (isDenied(root)) continue;
      items.push({ path: root, kind: "dir" });
    }
    return { dir: undefined, items, truncated: items.length >= limit };
  }

  const dir = path.resolve(params.dir);
  if (!isSafePathString(dir)) {
    return { dir: undefined, items: [], truncated: false, error: "invalid directory path" };
  }
  const allowedRoot = allowRoots.find((root) => isInsideRoot(root, dir));
  if (!allowedRoot || isDenied(dir)) {
    return { dir, items: [], truncated: false, error: "directory is not within allowRoots" };
  }

  let entries: Array<{ name: string; kind: "file" | "dir" }> = [];
  try {
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    for (const d of dirents) {
      if (!params.includeHidden && d.name.startsWith(".")) continue;
      if (d.isSymbolicLink()) continue; // do not follow symlinks via browsing
      if (d.isDirectory()) entries.push({ name: d.name, kind: "dir" });
      else if (d.isFile()) entries.push({ name: d.name, kind: "file" });
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { dir, items: [], truncated: false, error: `readdir failed: ${message}` };
  }

  // Sort: dirs first then files, lexicographic.
  entries = entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const out: FilesListDirItem[] = [];
  for (const entry of entries) {
    if (out.length >= limit) break;
    const full = path.join(dir, entry.name);
    if (!isSafePathString(full)) continue;
    if (!isInsideRoot(allowedRoot, full)) continue;
    if (isDenied(full)) continue;
    out.push({ path: full, kind: entry.kind });
  }
  return { dir, items: out, truncated: entries.length > out.length };
}
