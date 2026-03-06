/**
 * Account resolution: reads config from channels.dingtalk-group-bot,
 * merges per-account overrides, falls back to environment variables.
 */

import type { DingTalkChannelConfig, ResolvedDingTalkAccount } from "./types.js";

function getChannelConfig(cfg: any): DingTalkChannelConfig | undefined {
  return cfg?.channels?.["dingtalk-group-bot"];
}

function parseAllowedUserIds(raw: string | string[] | undefined): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(Boolean);
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * List all configured account IDs for this channel.
 * Returns ["default"] if there's a base config, plus any named accounts.
 */
export function listAccountIds(cfg: any): string[] {
  const channelCfg = getChannelConfig(cfg);
  if (!channelCfg) return [];

  const ids = new Set<string>();
  const hasBaseToken = channelCfg.accessToken || process.env.DINGTALK_ACCESS_TOKEN;
  if (hasBaseToken) {
    ids.add("default");
  }

  if (channelCfg.accounts) {
    for (const id of Object.keys(channelCfg.accounts)) {
      ids.add(id);
    }
  }

  return Array.from(ids);
}

/**
 * Resolve a specific account by ID with full defaults applied.
 * Falls back to env vars for the "default" account.
 */
export function resolveAccount(cfg: any, accountId?: string | null): ResolvedDingTalkAccount {
  const channelCfg = getChannelConfig(cfg) ?? {};
  const id = accountId || "default";

  const accountOverride = channelCfg.accounts?.[id] ?? {};

  const envAccessToken = process.env.DINGTALK_ACCESS_TOKEN ?? "";
  const envSecret = process.env.DINGTALK_SECRET ?? "";
  const envOutgoingToken = process.env.DINGTALK_OUTGOING_TOKEN ?? "";
  const envAllowedUserIds = process.env.DINGTALK_ALLOWED_USER_IDS ?? "";
  const envRateLimit = process.env.DINGTALK_RATE_LIMIT;
  const envBotName = process.env.OPENCLAW_BOT_NAME ?? "OpenClaw";

  return {
    accountId: id,
    enabled: accountOverride.enabled ?? channelCfg.enabled ?? true,
    accessToken: accountOverride.accessToken ?? channelCfg.accessToken ?? envAccessToken,
    secret: accountOverride.secret ?? channelCfg.secret ?? envSecret,
    outgoingToken: accountOverride.outgoingToken ?? channelCfg.outgoingToken ?? envOutgoingToken,
    webhookPath:
      accountOverride.webhookPath ?? channelCfg.webhookPath ?? "/webhook/dingtalk-group-bot",
    dmPolicy: accountOverride.dmPolicy ?? channelCfg.dmPolicy ?? "open",
    allowedUserIds: parseAllowedUserIds(
      accountOverride.allowedUserIds ?? channelCfg.allowedUserIds ?? envAllowedUserIds,
    ),
    rateLimitPerMinute:
      accountOverride.rateLimitPerMinute ??
      channelCfg.rateLimitPerMinute ??
      (envRateLimit ? parseInt(envRateLimit, 10) || 20 : 20),
    botName: accountOverride.botName ?? channelCfg.botName ?? envBotName,
  };
}
