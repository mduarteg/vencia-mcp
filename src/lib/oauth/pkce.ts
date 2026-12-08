import { createHash, timingSafeEqual } from "node:crypto";

export function isValidCodeVerifier(verifier: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier);
}

export function isValidS256Challenge(challenge: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

export function verifyS256(verifier: string, challenge: string): boolean {
  if (!isValidCodeVerifier(verifier) || !isValidS256Challenge(challenge)) {
    return false;
  }
  const computed = createHash("sha256")
    .update(verifier, "ascii")
    .digest("base64url");
  const a = Buffer.from(computed, "ascii");
  const b = Buffer.from(challenge, "ascii");
  return a.length === b.length && timingSafeEqual(a, b);
}
