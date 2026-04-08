export type UrlGuardPolicy = {
  allowedHostSuffixes: string[];
  requireHttps: boolean;
};

function isIpv4(host: string) {
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) {
    return null;
  }
  const parts = m.slice(1).map((x) => Number(x));
  if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return parts as [number, number, number, number];
}

function isPrivateIpv4(parts: [number, number, number, number]) {
  const [a, b] = parts;
  // 10.0.0.0/8
  if (a === 10) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  return false;
}

function isPrivateHostname(hostname: string) {
  const host = hostname.toLowerCase();
  if (host === "localhost") {
    return true;
  }
  const ipv4 = isIpv4(host);
  if (ipv4 && isPrivateIpv4(ipv4)) {
    return true;
  }
  // Best-effort: we do not resolve DNS here.
  // IPv6: treat loopback and link-local as private.
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }
  return false;
}

function isHostAllowed(hostname: string, allowedSuffixes: string[]) {
  const host = hostname.toLowerCase();
  return allowedSuffixes.some((suffix) => {
    const s = suffix.toLowerCase().trim();
    if (!s) {
      return false;
    }
    return host === s || host.endsWith(`.${s}`);
  });
}

export function validateExternalUrl(params: { url: string; policy: UrlGuardPolicy }):
  | { ok: true; parsed: URL }
  | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(params.url);
  } catch {
    return { ok: false, error: "invalid url" };
  }

  if (params.policy.requireHttps && parsed.protocol !== "https:") {
    return { ok: false, error: `blocked protocol: ${parsed.protocol}` };
  }
  if (!params.policy.requireHttps && parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: `blocked protocol: ${parsed.protocol}` };
  }

  if (isPrivateHostname(parsed.hostname)) {
    return { ok: false, error: `blocked private host: ${parsed.hostname}` };
  }

  if (params.policy.allowedHostSuffixes.length === 0) {
    return { ok: false, error: "blocked by policy: allowedHostSuffixes is empty" };
  }

  if (!isHostAllowed(parsed.hostname, params.policy.allowedHostSuffixes)) {
    return { ok: false, error: `blocked host: ${parsed.hostname}` };
  }

  return { ok: true, parsed };
}

