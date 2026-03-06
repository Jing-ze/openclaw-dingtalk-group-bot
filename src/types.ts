/**
 * Type definitions for the DingTalk Group Bot channel plugin.
 */

/** Raw channel config from openclaw.json channels.dingtalk-group-bot */
export interface DingTalkChannelConfig {
  enabled?: boolean;
  /** Webhook access_token for sending messages */
  accessToken?: string;
  /** SEC secret for HMAC-SHA256 signing of outbound webhook requests */
  secret?: string;
  /** Outgoing token — DingTalk uses this to sign inbound POST requests */
  outgoingToken?: string;
  /** Inbound webhook path for receiving Outgoing messages */
  webhookPath?: string;
  dmPolicy?: "open" | "allowlist" | "disabled";
  allowedUserIds?: string | string[];
  rateLimitPerMinute?: number;
  botName?: string;
  accounts?: Record<string, DingTalkAccountRaw>;
}

/** Raw per-account config (overrides base config) */
export interface DingTalkAccountRaw {
  enabled?: boolean;
  accessToken?: string;
  secret?: string;
  outgoingToken?: string;
  webhookPath?: string;
  dmPolicy?: "open" | "allowlist" | "disabled";
  allowedUserIds?: string | string[];
  rateLimitPerMinute?: number;
  botName?: string;
}

/** Fully resolved account config with defaults applied */
export interface ResolvedDingTalkAccount {
  accountId: string;
  enabled: boolean;
  accessToken: string;
  /** SEC secret for outbound signing */
  secret: string;
  /** Token for verifying inbound Outgoing webhook signatures */
  outgoingToken: string;
  webhookPath: string;
  dmPolicy: "open" | "allowlist" | "disabled";
  allowedUserIds: string[];
  rateLimitPerMinute: number;
  botName: string;
}

/** Payload received from DingTalk Outgoing mechanism */
export interface DingTalkOutgoingPayload {
  msgtype: string;
  text?: { content: string };
  msgId?: string;
  createAt?: number;
  conversationType?: string;
  conversationId?: string;
  conversationTitle?: string;
  senderId: string;
  senderNick: string;
  senderCorpId?: string;
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
  isAdmin?: boolean;
  isInAtList?: boolean;
  atUsers?: Array<{ dingtalkId: string; staffId?: string }>;
}
