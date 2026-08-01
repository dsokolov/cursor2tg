import type { Bot, Context } from "grammy";
import {
  canAccessWorkspace,
  userAllowedWorkspaces,
} from "../access.js";
import type {
  AgentManager,
  AppConfig,
  DialogRecord,
  MessageQueue,
  SessionState,
  SessionStore,
} from "../types.js";
import {
  buildBackToMenuKeyboard,
  buildDialogsKeyboard,
  buildMainMenu,
  buildModelsKeyboard,
  buildWorkspacesKeyboard,
  Cb,
  DIALOGS_MENU_TEXT,
  formatStatusText,
  MAIN_MENU_TEXT,
  MODELS_MENU_TEXT,
  WORKSPACES_MENU_TEXT,
  type QueueStatusInfo,
} from "./menus.js";

/** Dependencies needed by command / callback handlers (subset of BotDeps). */
export interface CommandDeps {
  config: AppConfig;
  store: SessionStore;
  agentManager: AgentManager;
  queue: MessageQueue;
  getState: (userId: number) => Promise<SessionState>;
  getQueueStatus: () => QueueStatusInfo | Promise<QueueStatusInfo>;
}

async function replyMenu(
  ctx: Context,
  text: string,
  keyboard: ReturnType<typeof buildMainMenu>,
  options?: { answerText?: string },
): Promise<void> {
  if (ctx.callbackQuery) {
    try {
      await ctx.answerCallbackQuery(
        options?.answerText !== undefined
          ? { text: options.answerText }
          : undefined,
      );
    } catch {
      // Already answered in this update.
    }
    try {
      await ctx.editMessageText(text, { reply_markup: keyboard });
      return;
    } catch {
      // Message unchanged or not editable — fall through to a new reply.
    }
  }
  await ctx.reply(text, { reply_markup: keyboard });
}

function requireUserId(ctx: Context): number | null {
  return ctx.from?.id ?? null;
}

function resolveWorkspacePath(
  config: AppConfig,
  alias: string | null,
): string | null {
  if (!alias) return null;
  return config.workspaces.find((w) => w.alias === alias)?.path ?? null;
}

function resolveModelLabel(config: AppConfig, modelId: string): string {
  return config.models.find((m) => m.id === modelId)?.label ?? modelId;
}

async function findActiveDialog(
  store: SessionStore,
  userId: number,
  state: SessionState,
): Promise<DialogRecord | null> {
  if (!state.activeWorkspaceAlias || !state.activeDialogId) return null;
  const dialogs = await store.listDialogs(userId, state.activeWorkspaceAlias);
  return dialogs.find((d) => d.id === state.activeDialogId) ?? null;
}

async function showMainMenu(ctx: Context): Promise<void> {
  await replyMenu(ctx, MAIN_MENU_TEXT, buildMainMenu());
}

async function showWorkspaces(ctx: Context, deps: CommandDeps): Promise<void> {
  const userId = requireUserId(ctx);
  if (userId === null) return;
  const state = await deps.getState(userId);
  await replyMenu(
    ctx,
    WORKSPACES_MENU_TEXT,
    buildWorkspacesKeyboard(
      userAllowedWorkspaces(deps.config, userId),
      state.activeWorkspaceAlias,
    ),
  );
}

async function showDialogs(ctx: Context, deps: CommandDeps): Promise<void> {
  const userId = requireUserId(ctx);
  if (userId === null) return;
  const state = await deps.getState(userId);
  const allowed = userAllowedWorkspaces(deps.config, userId);
  if (
    !state.activeWorkspaceAlias ||
    !canAccessWorkspace(deps.config, userId, state.activeWorkspaceAlias)
  ) {
    await replyMenu(
      ctx,
      "Сначала выберите каталог.",
      buildWorkspacesKeyboard(allowed, null),
    );
    return;
  }
  const dialogs = await deps.store.listDialogs(
    userId,
    state.activeWorkspaceAlias,
  );
  await replyMenu(
    ctx,
    DIALOGS_MENU_TEXT,
    buildDialogsKeyboard(dialogs, state.activeDialogId),
  );
}

async function showModels(ctx: Context, deps: CommandDeps): Promise<void> {
  const userId = requireUserId(ctx);
  if (userId === null) return;
  const state = await deps.getState(userId);
  await replyMenu(
    ctx,
    MODELS_MENU_TEXT,
    buildModelsKeyboard(deps.config.models, state.activeModelId),
  );
}

async function showStatus(ctx: Context, deps: CommandDeps): Promise<void> {
  const userId = requireUserId(ctx);
  if (userId === null) return;
  const state = await deps.getState(userId);
  const dialog = await findActiveDialog(deps.store, userId, state);
  const queue = await deps.getQueueStatus();
  const text = formatStatusText({
    state,
    workspacePath: resolveWorkspacePath(
      deps.config,
      state.activeWorkspaceAlias,
    ),
    dialog,
    modelLabel: resolveModelLabel(deps.config, state.activeModelId),
    queue,
  });
  await replyMenu(ctx, text, buildBackToMenuKeyboard());
}

async function handleCancel(ctx: Context, deps: CommandDeps): Promise<void> {
  const userId = requireUserId(ctx);
  if (userId === null) return;
  await deps.queue.cancelForUser(userId);
  await ctx.reply("Отменено. Ваша очередь очищена; текущий run остановлен, если он был ваш.");
}

/**
 * Register /start, /menu, /cancel and inline-menu callback handlers.
 */
export function registerCommands(bot: Bot, deps: CommandDeps): void {
  bot.command("start", async (ctx) => {
    await ctx.reply(
      "Привет! Это бот для работы с Cursor SDK.\n\nИспользуйте меню ниже или отправьте текст в активный диалог.",
      { reply_markup: buildMainMenu() },
    );
  });

  bot.command("menu", async (ctx) => {
    await showMainMenu(ctx);
  });

  bot.command("cancel", async (ctx) => {
    await handleCancel(ctx, deps);
  });

  bot.callbackQuery(Cb.main, async (ctx) => {
    await showMainMenu(ctx);
  });

  bot.callbackQuery(Cb.workspaces, async (ctx) => {
    await showWorkspaces(ctx, deps);
  });

  bot.callbackQuery(Cb.dialogs, async (ctx) => {
    await showDialogs(ctx, deps);
  });

  bot.callbackQuery(Cb.models, async (ctx) => {
    await showModels(ctx, deps);
  });

  bot.callbackQuery(Cb.status, async (ctx) => {
    await showStatus(ctx, deps);
  });

  bot.callbackQuery(Cb.newDialog, async (ctx) => {
    const userId = requireUserId(ctx);
    if (userId === null) return;
    const state = await deps.getState(userId);
    const allowed = userAllowedWorkspaces(deps.config, userId);
    if (
      !state.activeWorkspaceAlias ||
      !canAccessWorkspace(deps.config, userId, state.activeWorkspaceAlias)
    ) {
      await replyMenu(
        ctx,
        "Сначала выберите каталог.",
        buildWorkspacesKeyboard(allowed, null),
      );
      return;
    }
    const dialog = await deps.store.createDialog(
      userId,
      state.activeWorkspaceAlias,
      state.activeModelId,
    );
    await deps.store.setActive(userId, { activeDialogId: dialog.id });
    const dialogs = await deps.store.listDialogs(
      userId,
      state.activeWorkspaceAlias,
    );
    await replyMenu(
      ctx,
      `Создан диалог.\nАктивный: ${dialog.workspaceAlias} / без имени`,
      buildDialogsKeyboard(dialogs, dialog.id),
      { answerText: "Новый диалог создан" },
    );
  });

  bot.callbackQuery(/^ws:(.+)$/, async (ctx) => {
    const userId = requireUserId(ctx);
    if (userId === null) return;
    const alias = ctx.match[1];
    if (!canAccessWorkspace(deps.config, userId, alias)) {
      await ctx.answerCallbackQuery({ text: "Нет доступа к каталогу" });
      return;
    }
    await deps.store.setActive(userId, {
      activeWorkspaceAlias: alias,
      activeDialogId: null,
    });
    await replyMenu(
      ctx,
      `Каталог выбран: ${alias}\n\nТеперь выберите или создайте диалог.`,
      buildDialogsKeyboard(await deps.store.listDialogs(userId, alias), null),
      { answerText: `Каталог: ${alias}` },
    );
  });

  bot.callbackQuery(/^d:(.+)$/, async (ctx) => {
    const dialogId = ctx.match[1];
    if (dialogId === "new") return; // handled by Cb.newDialog

    const userId = requireUserId(ctx);
    if (userId === null) return;
    const state = await deps.getState(userId);
    const allowed = userAllowedWorkspaces(deps.config, userId);
    if (
      !state.activeWorkspaceAlias ||
      !canAccessWorkspace(deps.config, userId, state.activeWorkspaceAlias)
    ) {
      await replyMenu(
        ctx,
        "Сначала выберите каталог.",
        buildWorkspacesKeyboard(allowed, null),
      );
      return;
    }
    const dialogs = await deps.store.listDialogs(
      userId,
      state.activeWorkspaceAlias,
    );
    const dialog = dialogs.find((d) => d.id === dialogId);
    if (!dialog) {
      await ctx.answerCallbackQuery({ text: "Диалог не найден" });
      return;
    }
    await deps.store.setActive(userId, { activeDialogId: dialog.id });
    await replyMenu(
      ctx,
      `Активный диалог:\n${dialog.workspaceAlias} / ${dialog.name?.trim() || "без имени"}`,
      buildDialogsKeyboard(dialogs, dialog.id),
      { answerText: "Диалог выбран" },
    );
  });

  bot.callbackQuery(/^md:(.+)$/, async (ctx) => {
    const userId = requireUserId(ctx);
    if (userId === null) return;
    const modelId = ctx.match[1];
    const model = deps.config.models.find((m) => m.id === modelId);
    if (!model) {
      await ctx.answerCallbackQuery({ text: "Неизвестная модель" });
      return;
    }
    await deps.store.setActive(userId, { activeModelId: model.id });
    await replyMenu(
      ctx,
      `Модель выбрана: ${model.label}`,
      buildModelsKeyboard(deps.config.models, model.id),
      { answerText: `Модель: ${model.label}` },
    );
  });
}
