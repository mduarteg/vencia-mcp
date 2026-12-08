const MAX_REDIRECT_URI_LENGTH = 2000;
const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

export function isLoopbackRedirect(uri: URL): boolean {
  return uri.protocol === "http:" && LOOPBACK_HOSTNAMES.includes(uri.hostname);
}

export function isAllowedRedirectUri(uri: string): boolean {
  if (uri.length > MAX_REDIRECT_URI_LENGTH || uri.includes("#")) return false;
  const url = parse(uri);
  if (!url) return false;
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return url.hostname.length > 0;
  return isLoopbackRedirect(url);
}

export function matchesRegisteredRedirect(
  registered: readonly string[],
  candidate: string,
): boolean {
  if (registered.includes(candidate)) return true;
  const candidateUrl = parse(candidate);
  if (!candidateUrl || !isLoopbackRedirect(candidateUrl)) return false;
  return registered.some((entry) => {
    const entryUrl = parse(entry);
    if (!entryUrl || !isLoopbackRedirect(entryUrl)) return false;
    return (
      entryUrl.protocol === candidateUrl.protocol &&
      entryUrl.hostname === candidateUrl.hostname &&
      entryUrl.pathname === candidateUrl.pathname &&
      entryUrl.search === candidateUrl.search
    );
  });
}
