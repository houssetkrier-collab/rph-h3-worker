import type { Env } from "./types.ts";

export const AUTH_COOKIE_NAME = "__h3_auth";
export const CARD_COOKIE_NAME = "__h3_card";
export const BASE_COOKIE_NAME = "__h3_base";
const COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const textEncoder = new TextEncoder();

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return new Uint8Array(digest);
}

/**
 * Constant-time string equality backed by SHA-256 + Web Crypto timingSafeEqual.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(encoded: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signAuthSessionToken(secret: string, nowMs = Date.now()): Promise<string> {
  const expSec = Math.floor(nowMs / 1000) + COOKIE_MAX_AGE_SEC;
  const payload = `v1.${expSec}`;
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload)));
  return `${payload}.${toBase64Url(sig)}`;
}

export async function verifyAuthSessionToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const expSec = Number(parts[1]);
  const nowSec = Math.floor(nowMs / 1000);
  if (!/^\d{1,12}$/.test(parts[1]) || expSec <= nowSec || expSec > nowSec + COOKIE_MAX_AGE_SEC) return false;

  if (parts[2].length !== 43) return false;
  const providedSig = fromBase64Url(parts[2]);
  if (!providedSig || providedSig.byteLength !== 32 || toBase64Url(providedSig) !== parts[2]) return false;

  const key = await importHmacKey(secret);
  return crypto.subtle.verify("HMAC", key, providedSig, textEncoder.encode(`${parts[0]}.${parts[1]}`));
}

export function readCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const segments = cookieHeader.split(";");
  for (const segment of segments) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = segment.slice(0, eqIndex).trim();
    if (key === name) {
      return segment.slice(eqIndex + 1).trim();
    }
  }
  return null;
}

export function readDecodedCookieValue(cookieHeader: string | null, name: string): string {
  const raw = readCookieValue(cookieHeader, name);
  if (!raw) return "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return "";
  }
}

export function buildH3CookieHeader(name: string, value: string, isSecure: boolean): string {
  const encoded = value ? encodeURIComponent(value) : "";
  const attrs = [
    `${name}=${encoded}`,
    "Path=/__h3",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${encoded ? COOKIE_MAX_AGE_SEC : 0}`,
  ];
  if (isSecure) attrs.push("Secure");
  return attrs.join("; ");
}

export function buildAuthCookieHeader(token: string, isSecure: boolean): string {
  const attrs = [
    `${AUTH_COOKIE_NAME}=${token}`,
    "Path=/__h3",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${COOKIE_MAX_AGE_SEC}`,
  ];
  if (isSecure) attrs.push("Secure");
  return attrs.join("; ");
}

export function buildClearAuthCookieHeader(isSecure: boolean): string {
  const attrs = [
    `${AUTH_COOKIE_NAME}=`,
    "Path=/__h3",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecure) attrs.push("Secure");
  return attrs.join("; ");
}

export async function isRequestAuthorized(request: Request, env: Env): Promise<boolean> {
  const accessToken = (env.ACCESS_TOKEN ?? "").trim();
  if (!accessToken) return true;

  const headerToken = (request.headers.get("X-Access-Token") ?? "").trim();
  if (headerToken && (await constantTimeEqual(headerToken, accessToken))) {
    return true;
  }

  const cookieToken = readCookieValue(request.headers.get("Cookie"), AUTH_COOKIE_NAME);
  if (cookieToken && (await verifyAuthSessionToken(cookieToken, accessToken))) {
    return true;
  }

  return false;
}
