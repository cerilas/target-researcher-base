import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";

const COOKIE_NAME = "tto_admin_session";

function getAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || "").trim();
}

function getSigningSecret(): string {
  return (
    process.env.SESSION_SECRET ||
    process.env.ADMIN_PASSWORD ||
    "tto-researcher-default-secret"
  ).trim();
}

function createSignedToken(): string {
  const issuedAt = Date.now().toString();
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`admin:${issuedAt}`)
    .digest("base64url");
  return `${issuedAt}.${sig}`;
}

function verifySignedToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [issuedAt, sig] = parts;
  const expected = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`admin:${issuedAt}`)
    .digest("base64url");
  if (sig.length !== expected.length) return false;
  const validSig = crypto.timingSafeEqual(
    Buffer.from(sig),
    Buffer.from(expected)
  );
  if (!validSig) return false;
  const ageMs = Date.now() - Number(issuedAt);
  // 14 days session lifetime
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 14 * 24 * 3600 * 1000;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function isAuthEnabled(): boolean {
  return getAdminPassword().length > 0;
}

export function isAuthenticatedRequest(req: Request): boolean {
  if (!isAuthEnabled()) return true;
  const cookies = parseCookies(req.headers.cookie);
  return verifySignedToken(cookies[COOKIE_NAME]);
}

export function requireAdminAuth(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (isAuthenticatedRequest(req)) {
    next();
    return;
  }
  res.status(401).json({
    error: "Yönetim paneline erişmek için giriş yapmanız gerekiyor.",
    authRequired: true,
  });
}

export function handleAdminLogin(req: Request, res: Response): void {
  if (!isAuthEnabled()) {
    res.json({ ok: true, authEnabled: false });
    return;
  }
  const password = String(req.body?.password ?? "");
  const expected = getAdminPassword();

  const a = Buffer.from(password);
  const b = Buffer.from(expected);
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);

  if (!match) {
    res.status(401).json({ error: "Hatalı yönetici parolası." });
    return;
  }

  const token = createSignedToken();
  const secure = process.env.NODE_ENV === "production";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 24 * 3600}${secure ? "; Secure" : ""}`
  );
  res.json({ ok: true, authEnabled: true });
}

export function handleAdminLogout(_req: Request, res: Response): void {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
  res.json({ ok: true });
}
