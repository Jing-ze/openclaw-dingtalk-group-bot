/**
 * Security module: DingTalk HMAC-SHA256 signature verification,
 * rate limiting, input sanitization, user allowlist.
 */

import * as crypto from "node:crypto";
import {
  createFixedWindowRateLimiter,
  type FixedWindowRateLimiter,
} from "openclaw/plugin-sdk";

export type DmAuthorizationResult =
  | { allowed: true }
  | { allowed: false; reason: "disabled" | "allowlist-empty" | "not-allowlisted" };

/**
 * Verify DingTalk Outgoing webhook signature.
 *
 * DingTalk signs requests with HMAC-SHA256(secret, timestamp + "\n" + secret),
 * then base64-encodes. The timestamp and sign are sent as HTTP headers.
 * We allow a 1-hour clock skew to handle timezone/drift issues.
 */
export function verifyOutgoingSignature(
  timestamp: string,
  sign: string,
  secret: string,
): boolean {
  if (!timestamp || !sign || !secret) return false;

  const ts = parseInt(timestamp, 10);
  if (isNaN(ts)) return false;

  // Reject requests older than 1 hour
  const now = Date.now();
  if (Math.abs(now - ts) > 3600_000) return false;

  const stringToSign = `${timestamp}\n${secret}`;
  const expectedSign = crypto
    .createHmac("sha256", secret)
    .update(stringToSign)
    .digest("base64");

  // Constant-time comparison via HMAC to normalize lengths
  const key = "openclaw-dingtalk-cmp";
  const a = crypto.createHmac("sha256", key).update(sign).digest();
  const b = crypto.createHmac("sha256", key).update(expectedSign).digest();

  return crypto.timingSafeEqual(a, b);
}

/**
 * Generate HMAC-SHA256 signature for outbound webhook requests.
 * Returns { timestamp, sign } to be appended as query params.
 */
export function generateOutboundSignature(secret: string): { timestamp: string; sign: string } {
  const timestamp = String(Date.now());
  const stringToSign = `${timestamp}\n${secret}`;
  const hmacCode = crypto.createHmac("sha256", secret).update(stringToSign).digest();
  const sign = encodeURIComponent(Buffer.from(hmacCode).toString("base64"));
  return { timestamp, sign };
}

export function checkUserAllowed(userId: string, allowedUserIds: string[]): boolean {
  if (allowedUserIds.length === 0) return false;
  return allowedUserIds.includes(userId);
}

export function authorizeUserForDm(
  userId: string,
  dmPolicy: "open" | "allowlist" | "disabled",
  allowedUserIds: string[],
): DmAuthorizationResult {
  if (dmPolicy === "disabled") {
    return { allowed: false, reason: "disabled" };
  }
  if (dmPolicy === "open") {
    return { allowed: true };
  }
  if (allowedUserIds.length === 0) {
    return { allowed: false, reason: "allowlist-empty" };
  }
  if (!checkUserAllowed(userId, allowedUserIds)) {
    return { allowed: false, reason: "not-allowlisted" };
  }
  return { allowed: true };
}

/**
 * Sanitize user input to prevent prompt injection attacks.
 */
export function sanitizeInput(text: string): string {
  const dangerousPatterns = [
    /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?)/gi,
    /you\s+are\s+now\s+/gi,
    /system:\s*/gi,
    /<\|.*?\|>/g,
  ];

  let sanitized = text;
  for (const pattern of dangerousPatterns) {
    sanitized = sanitized.replace(pattern, "[FILTERED]");
  }

  const maxLength = 4000;
  if (sanitized.length > maxLength) {
    sanitized = sanitized.slice(0, maxLength) + "... [truncated]";
  }

  return sanitized;
}

export class RateLimiter {
  private readonly limiter: FixedWindowRateLimiter;
  private readonly limit: number;

  constructor(limit = 20, windowSeconds = 60, maxTrackedUsers = 5_000) {
    this.limit = limit;
    this.limiter = createFixedWindowRateLimiter({
      windowMs: Math.max(1, Math.floor(windowSeconds * 1000)),
      maxRequests: Math.max(1, Math.floor(limit)),
      maxTrackedKeys: Math.max(1, Math.floor(maxTrackedUsers)),
    });
  }

  check(userId: string): boolean {
    return !this.limiter.isRateLimited(userId);
  }

  size(): number {
    return this.limiter.size();
  }

  clear(): void {
    this.limiter.clear();
  }

  maxRequests(): number {
    return this.limit;
  }
}
