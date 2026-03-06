/**
 * DingTalk Group Bot Channel Plugin for OpenClaw.
 *
 * Implements the ChannelPlugin interface for DingTalk custom group robots,
 * using webhook for sending and the Outgoing mechanism for receiving.
 */

import {
  DEFAULT_ACCOUNT_ID,
  setAccountEnabledInConfigSection,
  registerPluginHttpRoute,
  buildChannelConfigSchema,
} from "openclaw/plugin-sdk";
import { z } from "zod";
import { listAccountIds, resolveAccount } from "./accounts.js";
import { sendTextMessage } from "./client.js";
import { getDingTalkRuntime } from "./runtime.js";
import type { ResolvedDingTalkAccount } from "./types.js";
import { createWebhookHandler } from "./webhook-handler.js";

const CHANNEL_ID = "dingtalk-group-bot";
const DingTalkConfigSchema = buildChannelConfigSchema(z.object({}).passthrough());

const activeRouteUnregisters = new Map<string, () => void>();

function waitUntilAbort(signal?: AbortSignal, onAbort?: () => void): Promise<void> {
  return new Promise((resolve) => {
    const complete = () => {
      onAbort?.();
      resolve();
    };
    if (!signal) return;
    if (signal.aborted) {
      complete();
      return;
    }
    signal.addEventListener("abort", complete, { once: true });
  });
}

export function createDingTalkGroupBotPlugin() {
  return {
    id: CHANNEL_ID,

    meta: {
      id: CHANNEL_ID,
      label: "DingTalk Group Bot",
      selectionLabel: "DingTalk Group Bot (Webhook)",
      detailLabel: "DingTalk Group Bot (Webhook)",
      docsPath: "/channels/dingtalk-group-bot",
      blurb: "Connect a DingTalk custom group robot to OpenClaw",
      order: 91,
    },

    capabilities: {
      chatTypes: ["group" as const],
      media: false,
      threads: false,
      reactions: false,
      edit: false,
      unsend: false,
      reply: false,
      effects: false,
      blockStreaming: false,
    },

    reload: { configPrefixes: [`channels.${CHANNEL_ID}`] },

    configSchema: DingTalkConfigSchema,

    config: {
      listAccountIds: (cfg: any) => listAccountIds(cfg),

      resolveAccount: (cfg: any, accountId?: string | null) => resolveAccount(cfg, accountId),

      defaultAccountId: (_cfg: any) => DEFAULT_ACCOUNT_ID,

      setAccountEnabled: ({ cfg, accountId, enabled }: any) => {
        const channelConfig = cfg?.channels?.[CHANNEL_ID] ?? {};
        if (accountId === DEFAULT_ACCOUNT_ID) {
          return {
            ...cfg,
            channels: {
              ...cfg.channels,
              [CHANNEL_ID]: { ...channelConfig, enabled },
            },
          };
        }
        return setAccountEnabledInConfigSection({
          cfg,
          sectionKey: `channels.${CHANNEL_ID}`,
          accountId,
          enabled,
        });
      },
    },

    pairing: {
      idLabel: "dingtalkUserId",
      normalizeAllowEntry: (entry: string) => entry.trim(),
      notifyApproval: async ({ cfg, id }: { cfg: any; id: string }) => {
        const account = resolveAccount(cfg);
        if (!account.accessToken || !account.secret) return;
        await sendTextMessage(
          account.accessToken,
          account.secret,
          `OpenClaw: user ${id} access approved.`,
        );
      },
    },

    security: {
      resolveDmPolicy: ({
        cfg,
        accountId,
        account,
      }: {
        cfg: any;
        accountId?: string | null;
        account: ResolvedDingTalkAccount;
      }) => {
        const resolvedAccountId = accountId ?? account.accountId ?? DEFAULT_ACCOUNT_ID;
        const channelCfg = (cfg as any).channels?.[CHANNEL_ID];
        const useAccountPath = Boolean(channelCfg?.accounts?.[resolvedAccountId]);
        const basePath = useAccountPath
          ? `channels.${CHANNEL_ID}.accounts.${resolvedAccountId}.`
          : `channels.${CHANNEL_ID}.`;
        return {
          policy: account.dmPolicy ?? "open",
          allowFrom: account.allowedUserIds ?? [],
          policyPath: `${basePath}dmPolicy`,
          allowFromPath: basePath,
          approveHint: `openclaw pairing approve ${CHANNEL_ID} <code>`,
          normalizeEntry: (raw: string) => raw.trim(),
        };
      },
      collectWarnings: ({ account }: { account: ResolvedDingTalkAccount }) => {
        const warnings: string[] = [];
        if (!account.accessToken) {
          warnings.push(
            "- DingTalk Group Bot: accessToken is not configured. The bot cannot send messages.",
          );
        }
        if (!account.secret) {
          warnings.push(
            "- DingTalk Group Bot: secret is not configured. Signature verification will fail.",
          );
        }
        if (account.dmPolicy === "allowlist" && account.allowedUserIds.length === 0) {
          warnings.push(
            '- DingTalk Group Bot: dmPolicy="allowlist" with empty allowedUserIds blocks all senders.',
          );
        }
        return warnings;
      },
    },

    messaging: {
      normalizeTarget: (target: string) => {
        const trimmed = target.trim();
        if (!trimmed) return undefined;
        return trimmed.replace(/^dingtalk[-_]?group[-_]?bot:/i, "").trim();
      },
      targetResolver: {
        looksLikeId: (id: string) => {
          const trimmed = id?.trim();
          if (!trimmed) return false;
          return /^dingtalk[-_]?group[-_]?bot:/i.test(trimmed) || trimmed.length > 0;
        },
        hint: "<conversationId>",
      },
    },

    directory: {
      self: async () => null,
      listPeers: async () => [],
      listGroups: async () => [],
    },

    outbound: {
      deliveryMode: "gateway" as const,
      textChunkLimit: 2000,

      sendText: async ({ to, text, accountId, cfg }: any) => {
        const account: ResolvedDingTalkAccount = resolveAccount(cfg ?? {}, accountId);

        if (!account.accessToken || !account.secret) {
          throw new Error("DingTalk Group Bot accessToken or secret not configured");
        }

        const ok = await sendTextMessage(account.accessToken, account.secret, text);
        if (!ok) {
          throw new Error("Failed to send message to DingTalk group");
        }
        return { channel: CHANNEL_ID, messageId: `dt-${Date.now()}`, chatId: to };
      },
    },

    gateway: {
      startAccount: async (ctx: any) => {
        const { cfg, accountId, log } = ctx;
        const account = resolveAccount(cfg, accountId);

        if (!account.enabled) {
          log?.info?.(`DingTalk Group Bot account ${accountId} is disabled, skipping`);
          return waitUntilAbort(ctx.abortSignal);
        }

        if (!account.accessToken || !account.secret) {
          log?.warn?.(
            `DingTalk Group Bot account ${accountId} not fully configured (missing accessToken or secret)`,
          );
          return waitUntilAbort(ctx.abortSignal);
        }

        log?.info?.(
          `Starting DingTalk Group Bot channel (account: ${accountId}, path: ${account.webhookPath})`,
        );

        const handler = createWebhookHandler({
          account,
          deliver: async (msg) => {
            const rt = getDingTalkRuntime();
            const currentCfg = await rt.config.loadConfig();

            const msgCtx = rt.channel.reply.finalizeInboundContext({
              Body: msg.body,
              RawBody: msg.body,
              CommandBody: msg.body,
              From: `${CHANNEL_ID}:${msg.from}`,
              To: `${CHANNEL_ID}:${msg.conversationId ?? msg.from}`,
              SessionKey: msg.sessionKey,
              AccountId: account.accountId,
              OriginatingChannel: CHANNEL_ID,
              OriginatingTo: `${CHANNEL_ID}:${msg.conversationId ?? msg.from}`,
              ChatType: msg.chatType,
              SenderName: msg.senderName,
              SenderId: msg.from,
              Provider: CHANNEL_ID,
              Surface: CHANNEL_ID,
              ConversationLabel: msg.conversationTitle || msg.senderName || msg.from,
              Timestamp: Date.now(),
              CommandAuthorized: true,
            });

            await rt.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
              ctx: msgCtx,
              cfg: currentCfg,
              dispatcherOptions: {
                deliver: async (payload: { text?: string; body?: string }) => {
                  const text = payload?.text ?? payload?.body;
                  if (text) {
                    await sendTextMessage(account.accessToken, account.secret, text);
                  }
                },
                onReplyStart: () => {
                  log?.info?.(`Agent reply started for ${msg.from}`);
                },
              },
            });

            return null;
          },
          log,
        });

        // Deregister stale route from previous start
        const routeKey = `${accountId}:${account.webhookPath}`;
        const prevUnregister = activeRouteUnregisters.get(routeKey);
        if (prevUnregister) {
          log?.info?.(`Deregistering stale route before re-registering: ${account.webhookPath}`);
          prevUnregister();
          activeRouteUnregisters.delete(routeKey);
        }

        const unregister = registerPluginHttpRoute({
          path: account.webhookPath,
          auth: "plugin",
          replaceExisting: true,
          pluginId: CHANNEL_ID,
          accountId: account.accountId,
          log: (msg: string) => log?.info?.(msg),
          handler,
        });
        activeRouteUnregisters.set(routeKey, unregister);

        log?.info?.(`Registered HTTP route: ${account.webhookPath} for DingTalk Group Bot`);

        return waitUntilAbort(ctx.abortSignal, () => {
          log?.info?.(`Stopping DingTalk Group Bot channel (account: ${accountId})`);
          if (typeof unregister === "function") unregister();
          activeRouteUnregisters.delete(routeKey);
        });
      },

      stopAccount: async (ctx: any) => {
        ctx.log?.info?.(`DingTalk Group Bot account ${ctx.accountId} stopped`);
      },
    },

    agentPrompt: {
      messageToolHints: () => [
        "",
        "### DingTalk Group Bot Formatting",
        "DingTalk custom robots support text and markdown messages.",
        "",
        "**Text messages**: Plain text with no special formatting.",
        "",
        "**Markdown messages**: Limited subset of Markdown:",
        "- Headers: `# H1` through `###### H6`",
        "- Bold: `**text**`",
        "- Links: `[text](url)`",
        "- Images: `![alt](url)`",
        "- Ordered lists: `1. item`",
        "- Unordered lists: `- item`",
        "- Blockquotes: `> text`",
        "",
        "**Limitations**:",
        "- No code blocks or inline code",
        "- No tables",
        "- No message editing after send",
        "- Keep messages under 2000 characters",
        "- Custom robots can only send to the group, not to individuals",
        "",
        "**Best practices**:",
        "- Use clear, concise responses",
        "- Use line breaks and lists for readability",
        "- Include links as `[label](url)` for clickable references",
      ],
    },
  };
}
