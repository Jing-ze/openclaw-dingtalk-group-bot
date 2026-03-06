/**
 * Inbound webhook handler for DingTalk Outgoing mechanism.
 * Parses JSON body, validates token/HMAC signature, delivers to agent.
 */

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isRequestBodyLimitError,
  readRequestBodyWithLimit,
  requestBodyErrorToText,
} from "openclaw/plugin-sdk";
import { sendTextMessage } from "./client.js";
import { verifyOutgoingSignature, authorizeUserForDm, sanitizeInput, RateLimiter } from "./security.js";
import type { DingTalkOutgoingPayload, ResolvedDingTalkAccount } from "./types.js";

const rateLimiters = new Map<string, RateLimiter>();

function getRateLimiter(account: ResolvedDingTalkAccount): RateLimiter {
  let rl = rateLimiters.get(account.accountId);
  if (!rl || rl.maxRequests() !== account.rateLimitPerMinute) {
    rl?.clear();
    rl = new RateLimiter(account.rateLimitPerMinute);
    rateLimiters.set(account.accountId, rl);
  }
  return rl;
}

async function readBody(req: IncomingMessage): Promise<
  | { ok: true; body: string }
  | { ok: false; statusCode: number; error: string }
> {
  try {
    const body = await readRequestBodyWithLimit(req, {
      maxBytes: 1_048_576,
      timeoutMs: 30_000,
    });
    return { ok: true, body };
  } catch (err) {
    if (isRequestBodyLimitError(err)) {
      return {
        ok: false,
        statusCode: err.statusCode,
        error: requestBodyErrorToText(err.code),
      };
    }
    return { ok: false, statusCode: 400, error: "Invalid request body" };
  }
}

function respondJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>) {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function respondEmpty(res: ServerResponse) {
  respondJson(res, 200, { msgtype: "empty", empty: {} });
}

function headerValue(header: string | string[] | undefined): string | undefined {
  if (Array.isArray(header)) return header[0]?.trim();
  return header?.trim() || undefined;
}

export interface WebhookHandlerDeps {
  account: ResolvedDingTalkAccount;
  deliver: (msg: {
    body: string;
    from: string;
    senderName: string;
    provider: string;
    chatType: string;
    sessionKey: string;
    accountId: string;
    conversationId?: string;
    conversationTitle?: string;
  }) => Promise<string | null>;
  log?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

/**
 * Create an HTTP request handler for DingTalk Outgoing mechanism.
 *
 * Flow:
 * 1. Parse JSON body
 * 2. Verify HMAC-SHA256 signature from headers
 * 3. Check user allowlist
 * 4. Check rate limit
 * 5. Sanitize input
 * 6. ACK request immediately with empty response
 * 7. Deliver to agent asynchronously, send reply via webhook
 */
export function createWebhookHandler(deps: WebhookHandlerDeps) {
  const { account, deliver, log } = deps;
  const rateLimiter = getRateLimiter(account);

  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      respondJson(res, 405, { error: "Method not allowed" });
      return;
    }

    // DingTalk Outgoing sends the token in a `token` header (plain comparison).
    // It may also send `timestamp` + `sign` headers for HMAC verification.
    const incomingToken = headerValue(req.headers["token"]);
    const timestamp = headerValue(req.headers["timestamp"]);
    const sign = headerValue(req.headers["sign"]);

    let authenticated = false;

    if (incomingToken && account.outgoingToken) {
      // Constant-time token comparison
      const expected = Buffer.from(account.outgoingToken);
      const actual = Buffer.from(incomingToken);
      if (expected.length === actual.length) {
        authenticated = timingSafeEqual(expected, actual);
      }
    }

    if (!authenticated && timestamp && sign) {
      // Fallback: HMAC-SHA256 signature verification (outgoingToken or SEC secret)
      authenticated =
        verifyOutgoingSignature(timestamp, sign, account.outgoingToken) ||
        (!!account.secret && verifyOutgoingSignature(timestamp, sign, account.secret));
    }

    if (!authenticated) {
      log?.warn(`Unauthorized request from ${req.socket?.remoteAddress}`);
      respondJson(res, 401, { error: "Unauthorized" });
      return;
    }

    const bodyResult = await readBody(req);
    if (!bodyResult.ok) {
      log?.error("Failed to read request body", bodyResult.error);
      respondJson(res, bodyResult.statusCode, { error: bodyResult.error });
      return;
    }

    let payload: DingTalkOutgoingPayload;
    try {
      payload = JSON.parse(bodyResult.body);
    } catch {
      log?.warn("Failed to parse webhook payload");
      respondJson(res, 400, { error: "Invalid JSON body" });
      return;
    }

    if (!payload.senderId || !payload.text?.content) {
      respondJson(res, 400, { error: "Missing required fields (senderId, text.content)" });
      return;
    }

    // DM policy authorization
    const auth = authorizeUserForDm(payload.senderId, account.dmPolicy, account.allowedUserIds);
    if (!auth.allowed) {
      if (auth.reason === "disabled") {
        respondJson(res, 403, { error: "Messages are disabled" });
        return;
      }
      if (auth.reason === "allowlist-empty") {
        log?.warn("DingTalk allowlist is empty while dmPolicy=allowlist; rejecting message");
        respondJson(res, 403, { error: "Allowlist is empty." });
        return;
      }
      log?.warn(`Unauthorized user: ${payload.senderId}`);
      respondJson(res, 403, { error: "User not authorized" });
      return;
    }

    if (!rateLimiter.check(payload.senderId)) {
      log?.warn(`Rate limit exceeded for user: ${payload.senderId}`);
      respondJson(res, 429, { error: "Rate limit exceeded" });
      return;
    }

    let cleanText = sanitizeInput(payload.text.content);

    // Strip bot @mention prefix (DingTalk prepends the bot name when @'d)
    if (account.botName && cleanText.startsWith(`@${account.botName}`)) {
      cleanText = cleanText.slice(account.botName.length + 1).trim();
    }
    // Also strip a bare leading space that DingTalk sometimes adds
    cleanText = cleanText.replace(/^\s+/, "");

    if (!cleanText) {
      respondEmpty(res);
      return;
    }

    const preview = cleanText.length > 100 ? `${cleanText.slice(0, 100)}...` : cleanText;
    log?.info(`Message from ${payload.senderNick} (${payload.senderId}): ${preview}`);

    // ACK immediately so DingTalk does not time out
    respondEmpty(res);

    // Deliver to agent asynchronously
    try {
      // Use conversationId for session isolation per group
      const sessionKey = `dingtalk-group-bot-${payload.conversationId ?? payload.senderId}`;
      const deliverPromise = deliver({
        body: cleanText,
        from: payload.senderId,
        senderName: payload.senderNick,
        provider: "dingtalk-group-bot",
        chatType: "group",
        sessionKey,
        accountId: account.accountId,
        conversationId: payload.conversationId,
        conversationTitle: payload.conversationTitle,
      });

      const timeoutPromise = new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error("Agent response timeout (120s)")), 120_000),
      );

      const reply = await Promise.race([deliverPromise, timeoutPromise]);

      if (reply) {
        await sendTextMessage(account.accessToken, account.secret, reply, [payload.senderId]);
        const replyPreview = reply.length > 100 ? `${reply.slice(0, 100)}...` : reply;
        log?.info(`Reply sent to group (@${payload.senderNick}): ${replyPreview}`);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? `${err.message}\n${err.stack}` : String(err);
      log?.error(`Failed to process message from ${payload.senderNick}: ${errMsg}`);
      await sendTextMessage(
        account.accessToken,
        account.secret,
        "Sorry, an error occurred while processing your message.",
        [payload.senderId],
      );
    }
  };
}
