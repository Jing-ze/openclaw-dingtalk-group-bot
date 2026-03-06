# OpenClaw DingTalk Group Bot Plugin

[OpenClaw](https://github.com/openclaw/openclaw) channel plugin for **DingTalk custom group robots** (钉钉自定义群聊机器人).

Sends messages via the DingTalk webhook API and receives messages via the DingTalk Outgoing mechanism, giving your OpenClaw agent a presence in DingTalk group chats.

## Features

- Receive group messages via DingTalk Outgoing webhook
- Reply via DingTalk custom robot webhook (text & markdown)
- HMAC-SHA256 signed outbound requests
- Token-based inbound authentication
- @mention the sender in replies
- Rate limiting and input sanitization
- Per-account multi-bot configuration

## Prerequisites

1. **OpenClaw** installed and running (`npm i -g openclaw`)
2. A **DingTalk group** where you have admin access
3. A **custom robot** created in the group settings

## Installation

```bash
openclaw plugins install github:Jing-ze/openclaw-dingtalk-group-bot
```

Restart the gateway after installation:

```bash
openclaw gateway restart
# or kill and restart manually
```

## DingTalk Robot Setup

### Step 1: Create Custom Robot

1. Open the DingTalk group → Settings → Smart Group Assistant → Add Robot
2. Choose **Custom (via Webhook)**
3. Security setting: select **Sign** (加签), copy the `SEC...` secret
4. Copy the **Webhook URL** — it contains the `access_token`

Example webhook URL:

```
https://oapi.dingtalk.com/robot/send?access_token=<your-access-token>
```

### Step 2: Configure Outgoing

1. In the robot settings, enable **Outgoing**
2. Set the **POST URL** to your OpenClaw gateway's webhook endpoint:

```
https://<your-domain>/webhook/dingtalk-group-bot?token=<gateway-token>
```

3. Copy the **Token** shown on the Outgoing configuration page

> The `<gateway-token>` is the OpenClaw gateway HTTP auth token, shown when the gateway starts. You can find it in `~/.openclaw/openclaw.json` under `gateway.token`.

### Step 3: Network Access

DingTalk must be able to reach your OpenClaw gateway from the internet.

**Option A: Direct port exposure**
Open your firewall / cloud security group for the gateway port (default `18789`).

**Option B: Cloudflare Tunnel (recommended for testing)**

```bash
cloudflared tunnel --url http://localhost:18789
```

This gives you a public `https://xxx.trycloudflare.com` URL. Use it as the POST URL in Step 2. Note: the URL changes on each restart with free tunnels.

## OpenClaw Configuration

Configure the plugin via `openclaw config set`:

```bash
# Robot webhook access_token (from the webhook URL)
openclaw config set channels.dingtalk-group-bot.accessToken "<access-token>"

# SEC secret for signing outbound messages (starts with SEC)
openclaw config set channels.dingtalk-group-bot.secret "<SEC-secret>"

# Outgoing token for verifying inbound requests
openclaw config set channels.dingtalk-group-bot.outgoingToken "<outgoing-token>"
```

### Optional Settings

```bash
# DM policy: "open" (default), "allowlist", or "disabled"
openclaw config set channels.dingtalk-group-bot.dmPolicy "open"

# Allowed user IDs (comma-separated, only used when dmPolicy=allowlist)
openclaw config set channels.dingtalk-group-bot.allowedUserIds "user1,user2"

# Rate limit per user per minute (default: 20)
openclaw config set channels.dingtalk-group-bot.rateLimitPerMinute 20

# Bot display name (used to strip @mention prefix)
openclaw config set channels.dingtalk-group-bot.botName "MyBot"

# Custom webhook path (default: /webhook/dingtalk-group-bot)
openclaw config set channels.dingtalk-group-bot.webhookPath "/webhook/dingtalk-group-bot"
```

### Environment Variable Fallbacks

All settings can also be provided via environment variables:

| Config Key | Environment Variable |
|---|---|
| `accessToken` | `DINGTALK_ACCESS_TOKEN` |
| `secret` | `DINGTALK_SECRET` |
| `outgoingToken` | `DINGTALK_OUTGOING_TOKEN` |
| `allowedUserIds` | `DINGTALK_ALLOWED_USER_IDS` |
| `rateLimitPerMinute` | `DINGTALK_RATE_LIMIT` |
| `botName` | `OPENCLAW_BOT_NAME` |

## Usage

1. In your DingTalk group, @mention the robot with a message
2. The robot receives the message via Outgoing webhook → OpenClaw agent processes it → reply is sent back to the group via the robot webhook
3. The reply will @mention the person who asked

## Architecture

```
DingTalk Group                         OpenClaw Gateway
┌─────────────┐                      ┌──────────────────┐
│ User @robot  │──── Outgoing POST──▶│ webhook-handler  │
│  "hello"     │                      │  ↓ verify token  │
│              │                      │  ↓ deliver()     │
│              │                      │  ↓ agent reply   │
│ Bot replies: │◀── Robot Webhook ───│  ↓ sendText()    │
│  "@User hi!" │                      └──────────────────┘
└─────────────┘
```

## License

MIT
