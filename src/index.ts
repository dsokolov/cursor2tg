import type { Bot } from "grammy";
import { canAccessWorkspace } from "./access.js";
import {
  CursorAgentError,
  createCursorAgentManager,
  CursorCancelledError,
  CursorRunFailedError,
} from "./cursor/agentManager.js";
import { loadConfig } from "./config.js";
import { createBot } from "./bot/bot.js";
import { logAccess } from "./bot/accessLog.js";
import { FileSessionStore } from "./session/store.js";
import { SerialMessageQueue } from "./session/queue.js";
import { sendFinalReply, sendThinking } from "./telegram/replies.js";

async function main(): Promise<void> {
  const { config, secrets } = await loadConfig();

  const store = new FileSessionStore({
    storage: config.storage,
    defaultModelId: config.defaultModelId,
  });
  await store.ensureDirs();
  await store.migrateLegacy(config.users);
  await store.gc();

  const agentManager = createCursorAgentManager(config, secrets.cursorApiKey);

  // Assigned before any queued job runs (jobs process after bot.start).
  let bot!: Bot;

  const queue = new SerialMessageQueue(
    async (job, signal) => {
      const { text, chatId, userId } = job;

      if (signal.aborted) return;

      await sendThinking(bot.api, chatId);

      if (signal.aborted) return;

      const state = await store.loadState(userId);
      if (!state.activeWorkspaceAlias || !state.activeDialogId) {
        await bot.api.sendMessage(
          chatId,
          "Сначала выберите каталог и диалог.",
        );
        return;
      }

      if (
        !canAccessWorkspace(config, userId, state.activeWorkspaceAlias)
      ) {
        await bot.api.sendMessage(chatId, "Нет доступа к активному каталогу.");
        return;
      }

      const workspace = config.workspaces.find(
        (w) => w.alias === state.activeWorkspaceAlias,
      );
      if (!workspace) {
        await bot.api.sendMessage(chatId, "Каталог из конфига не найден.");
        return;
      }

      const dialog = await store.getDialog(state.activeDialogId);
      if (!dialog || dialog.ownerUserId !== userId) {
        await bot.api.sendMessage(chatId, "Активный диалог не найден.");
        return;
      }

      const modelId = state.activeModelId || dialog.modelId;

      try {
        await agentManager.ensureDialog(dialog, workspace.path, modelId);

        if (dialog.agentId) {
          await store.saveAgentId(dialog.id, dialog.agentId);
        }

        if (signal.aborted) return;

        const reply = await agentManager.runPrompt(dialog, text);

        if (dialog.agentId) {
          await store.saveAgentId(dialog.id, dialog.agentId);
        }

        try {
          const name = await agentManager.refreshName(dialog);
          if (name !== null || dialog.name) {
            await store.updateName(dialog.id, dialog.name);
          }
        } catch (err) {
          console.warn("refreshName failed:", err);
        }

        if (signal.aborted) return;

        await sendFinalReply(bot.api, chatId, reply);
      } catch (err) {
        if (signal.aborted || err instanceof CursorCancelledError) {
          return;
        }

        // Do not forward raw SDK/runtime messages to Telegram (paths, prompts, internals).
        let message: string;
        if (err instanceof CursorAgentError) {
          message = "Не удалось запустить агента.";
        } else if (err instanceof CursorRunFailedError) {
          message = "Ошибка выполнения агента.";
        } else {
          message = "Произошла ошибка при обработке запроса.";
        }

        console.error("prompt failed:", err);
        try {
          await bot.api.sendMessage(chatId, message);
        } catch (sendErr) {
          console.error("failed to send error reply:", sendErr);
        }
      }
    },
    {
      onAbortCurrent: () => agentManager.cancel(),
    },
  );

  bot = createBot({
    token: secrets.telegramBotToken,
    config,
    store,
    agentManager,
    queue,
    getState: (userId) => store.loadState(userId),
    getQueueStatus: () => queue.getStatus(),
    logAccess: (userId, username, allowed) =>
      logAccess(config.storage.dir, userId, username, allowed),
    enqueue: (text, chatId, userId) => queue.enqueue(text, chatId, userId),
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`shutting down (${signal})…`);
    try {
      await queue.cancelAll();
      bot.stop();
      await agentManager.dispose();
    } catch (err) {
      console.error("shutdown error:", err);
    }
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  console.log("cursor2tg starting (long polling)…");
  await bot.start({
    onStart: (info) => {
      console.log(`bot @${info.username} ready`);
    },
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
