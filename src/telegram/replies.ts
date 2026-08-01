import type { Api } from "grammy";
import type { Message } from "grammy/types";

/** Telegram Bot API hard limit for text messages. */
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

export const THINKING_TEXT = "Думаю…";

/**
 * Split text into chunks that fit Telegram's message length limit.
 * Prefers breaking on newlines, then spaces, then hard-cuts.
 */
export function splitMessage(
  text: string,
  maxLen = TELEGRAM_MAX_MESSAGE_LENGTH,
): string[] {
  if (text.length === 0) return [""];
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf("\n", maxLen);
    if (splitAt < Math.floor(maxLen * 0.5)) {
      splitAt = remaining.lastIndexOf(" ", maxLen);
    }
    if (splitAt < Math.floor(maxLen * 0.5)) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
    if (remaining.startsWith("\n")) {
      remaining = remaining.slice(1);
    }
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}

/** Send the «Думаю…» placeholder while the agent runs. */
export async function sendThinking(
  api: Api,
  chatId: number,
): Promise<Message.TextMessage> {
  return api.sendMessage(chatId, THINKING_TEXT);
}

/** Send the final answer, splitting into ≤4096-character messages. */
export async function sendFinalReply(
  api: Api,
  chatId: number,
  text: string,
): Promise<Message.TextMessage[]> {
  const body = text.length > 0 ? text : "(пустой ответ)";
  const parts = splitMessage(body);
  const sent: Message.TextMessage[] = [];
  for (const part of parts) {
    sent.push(await api.sendMessage(chatId, part));
  }
  return sent;
}
