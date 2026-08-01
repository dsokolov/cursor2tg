import { Bot, type Context, type NextFunction } from "grammy";
import {
  canAccessWorkspace,
  isAllowedUser,
  userAllowedWorkspaces,
} from "../access.js";
import type {
  AgentManager,
  AppConfig,
  MessageQueue,
  SessionState,
  SessionStore,
} from "../types.js";
import { registerCommands, type CommandDeps } from "./commands.js";
import {
  buildDialogsKeyboard,
  buildWorkspacesKeyboard,
  type QueueStatusInfo,
} from "./menus.js";

/**
 * Dependencies injected by Agent D when wiring store / queue / agentManager.
 * Telegram UI does not own persistence, Cursor SDK, or queue internals.
 */
export interface BotDeps extends CommandDeps {
  token: string;
  /** Append-only access log (Agent A). */
  logAccess: (
    userId: number,
    username: string | undefined,
    allowed: boolean,
  ) => void | Promise<void>;
  /**
   * Enqueue user text for the active dialog.
   * Agent D wires MessageQueue (+ thinking/final replies in the worker).
   */
  enqueue: (text: string, chatId: number, userId: number) => Promise<void>;
}

export type { QueueStatusInfo };

/**
 * Build a grammY bot with access logging, allowlist gate, menus, and text enqueue.
 */
export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token);

  bot.use(async (ctx: Context, next: NextFunction) => {
    const user = ctx.from;
    if (!user) {
      return;
    }

    const allowed = isAllowedUser(deps.config, user.id);
    await deps.logAccess(user.id, user.username, allowed);

    if (!allowed) {
      if (ctx.callbackQuery) {
        await ctx.answerCallbackQuery({ text: "Нет доступа" });
      } else if (ctx.message) {
        await ctx.reply("Нет доступа.");
      }
      return;
    }

    await next();
  });

  registerCommands(bot, deps);

  bot.on("message:text", async (ctx) => {
    const text = ctx.message.text;
    // Slash commands are handled by bot.command; ignore any leftover.
    if (text.startsWith("/")) {
      return;
    }

    const userId = ctx.from.id;
    const state = await deps.getState(userId);
    const allowedWorkspaces = userAllowedWorkspaces(deps.config, userId);

    if (!state.activeWorkspaceAlias) {
      await ctx.reply("Сначала выберите каталог.", {
        reply_markup: buildWorkspacesKeyboard(allowedWorkspaces, null),
      });
      return;
    }

    if (
      !canAccessWorkspace(deps.config, userId, state.activeWorkspaceAlias)
    ) {
      await deps.store.setActive(userId, {
        activeWorkspaceAlias: null,
        activeDialogId: null,
      });
      await ctx.reply("Нет доступа к активному каталогу. Выберите другой.", {
        reply_markup: buildWorkspacesKeyboard(allowedWorkspaces, null),
      });
      return;
    }

    if (!state.activeDialogId) {
      const dialogs = await deps.store.listDialogs(
        userId,
        state.activeWorkspaceAlias,
      );
      await ctx.reply("Сначала выберите или создайте диалог.", {
        reply_markup: buildDialogsKeyboard(dialogs, null),
      });
      return;
    }

    await deps.enqueue(text, ctx.chat.id, userId);
  });

  bot.catch((err) => {
    console.error("bot error:", err.error);
  });

  return bot;
}

/** Convenience re-export of types used when constructing BotDeps. */
export type {
  AgentManager,
  AppConfig,
  MessageQueue,
  SessionState,
  SessionStore,
};
