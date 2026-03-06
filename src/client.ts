/**
 * DingTalk Group Bot HTTP client.
 * Sends messages TO DingTalk group via the custom robot webhook URL.
 */

import * as https from "node:https";
import { generateOutboundSignature } from "./security.js";

// DingTalk custom robot limit: 20 messages per minute
const MIN_SEND_INTERVAL_MS = 3000;
let lastSendTime = 0;

/**
 * Send a text message to a DingTalk group via the custom robot webhook.
 *
 * @param accessToken - Robot webhook access_token
 * @param secret - Robot HMAC secret for signing
 * @param text - Message text
 * @param atUserIds - Optional list of user IDs to @mention
 * @param atMobiles - Optional list of mobile numbers to @mention
 * @param isAtAll - Whether to @everyone
 * @returns true if sent successfully
 */
export async function sendTextMessage(
  accessToken: string,
  secret: string,
  text: string,
  atUserIds?: string[],
  atMobiles?: string[],
  isAtAll = false,
): Promise<boolean> {
  const { timestamp, sign } = generateOutboundSignature(secret);
  const url = `https://oapi.dingtalk.com/robot/send?access_token=${accessToken}&timestamp=${timestamp}&sign=${sign}`;

  const body = JSON.stringify({
    msgtype: "text",
    text: { content: text },
    at: {
      atUserIds: atUserIds ?? [],
      atMobiles: atMobiles ?? [],
      isAtAll,
    },
  });

  // Rate limit to stay under DingTalk's 20/min limit
  const now = Date.now();
  const elapsed = now - lastSendTime;
  if (elapsed < MIN_SEND_INTERVAL_MS) {
    await sleep(MIN_SEND_INTERVAL_MS - elapsed);
  }

  const maxRetries = 3;
  const baseDelay = 500;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const result = await doPost(url, body);
      lastSendTime = Date.now();
      if (result.ok) return true;
    } catch {
      // will retry
    }

    if (attempt < maxRetries - 1) {
      await sleep(baseDelay * Math.pow(2, attempt));
    }
  }

  return false;
}

/**
 * Send a markdown message to a DingTalk group via the custom robot webhook.
 */
export async function sendMarkdownMessage(
  accessToken: string,
  secret: string,
  title: string,
  markdownText: string,
  atUserIds?: string[],
  atMobiles?: string[],
  isAtAll = false,
): Promise<boolean> {
  const { timestamp, sign } = generateOutboundSignature(secret);
  const url = `https://oapi.dingtalk.com/robot/send?access_token=${accessToken}&timestamp=${timestamp}&sign=${sign}`;

  const body = JSON.stringify({
    msgtype: "markdown",
    markdown: { title, text: markdownText },
    at: {
      atUserIds: atUserIds ?? [],
      atMobiles: atMobiles ?? [],
      isAtAll,
    },
  });

  const now = Date.now();
  const elapsed = now - lastSendTime;
  if (elapsed < MIN_SEND_INTERVAL_MS) {
    await sleep(MIN_SEND_INTERVAL_MS - elapsed);
  }

  const maxRetries = 3;
  const baseDelay = 500;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const result = await doPost(url, body);
      lastSendTime = Date.now();
      if (result.ok) return true;
    } catch {
      // will retry
    }

    if (attempt < maxRetries - 1) {
      await sleep(baseDelay * Math.pow(2, attempt));
    }
  }

  return false;
}

interface PostResult {
  ok: boolean;
  errcode?: number;
  errmsg?: string;
}

function doPost(url: string, body: string): Promise<PostResult> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: 30_000,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(data);
            resolve({
              ok: parsed.errcode === 0,
              errcode: parsed.errcode,
              errmsg: parsed.errmsg,
            });
          } catch {
            resolve({ ok: res.statusCode === 200 });
          }
        });
      },
    );

    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Request timeout"));
    });
    req.write(body);
    req.end();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
