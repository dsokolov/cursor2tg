import { InlineKeyboard } from "grammy";
import type {
  DialogRecord,
  ModelConfig,
  SessionState,
  WorkspaceConfig,
} from "../types.js";

/** Callback data prefixes (must stay ≤64 bytes total per button). */
export const Cb = {
  main: "m:main",
  workspaces: "m:ws",
  dialogs: "m:dlg",
  models: "m:mdl",
  status: "m:st",
  newDialog: "d:new",
  workspace: (alias: string) => `ws:${alias}`,
  dialog: (id: string) => `d:${id}`,
  model: (id: string) => `md:${id}`,
} as const;

export interface QueueStatusInfo {
  length: number;
  busy: boolean;
}

export interface StatusView {
  state: SessionState;
  workspacePath: string | null;
  dialog: DialogRecord | null;
  modelLabel: string;
  queue: QueueStatusInfo;
}

/** Label for a dialog button: `alias / name` (placeholder if unnamed). */
export function formatDialogLabel(dialog: DialogRecord): string {
  const name = dialog.name?.trim() || "без имени";
  return `${dialog.workspaceAlias} / ${name}`;
}

export function buildMainMenu(): InlineKeyboard {
  return new InlineKeyboard()
    .text("Каталог", Cb.workspaces)
    .row()
    .text("Диалоги", Cb.dialogs)
    .row()
    .text("Модель", Cb.models)
    .row()
    .text("Статус", Cb.status);
}

export function buildWorkspacesKeyboard(
  workspaces: WorkspaceConfig[],
  activeAlias?: string | null,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const ws of workspaces) {
    const mark = ws.alias === activeAlias ? "✓ " : "";
    kb.text(`${mark}${ws.alias}`, Cb.workspace(ws.alias)).row();
  }
  kb.text("« Меню", Cb.main);
  return kb;
}

export function buildDialogsKeyboard(
  dialogs: DialogRecord[],
  activeDialogId?: string | null,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const dialog of dialogs) {
    const mark = dialog.id === activeDialogId ? "✓ " : "";
    const label = `${mark}${formatDialogLabel(dialog)}`;
    // Telegram button text limit is generous; trim for readability.
    const text = label.length > 64 ? `${label.slice(0, 61)}…` : label;
    kb.text(text, Cb.dialog(dialog.id)).row();
  }
  kb.text("Новый диалог", Cb.newDialog).row();
  kb.text("« Меню", Cb.main);
  return kb;
}

export function buildModelsKeyboard(
  models: ModelConfig[],
  activeModelId?: string | null,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const model of models) {
    const mark = model.id === activeModelId ? "✓ " : "";
    kb.text(`${mark}${model.label}`, Cb.model(model.id)).row();
  }
  kb.text("« Меню", Cb.main);
  return kb;
}

export function buildBackToMenuKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text("« Меню", Cb.main);
}

/** Human-readable status block for the Статус screen. */
export function formatStatusText(view: StatusView): string {
  const cwd = view.workspacePath ?? "не выбран";
  const ws = view.state.activeWorkspaceAlias ?? "не выбран";
  const dialogLabel = view.dialog
    ? formatDialogLabel(view.dialog)
    : "не выбран";
  const queueState = view.queue.busy ? "занят" : "свободен";
  return [
    "Статус",
    "",
    `Каталог: ${ws}`,
    `Путь: ${cwd}`,
    `Диалог: ${dialogLabel}`,
    `Модель: ${view.modelLabel}`,
    `Очередь: ${view.queue.length}`,
    `Состояние: ${queueState}`,
  ].join("\n");
}

export const MAIN_MENU_TEXT =
  "Cursor бот\n\nВыберите действие или отправьте текст в активный диалог.";

export const WORKSPACES_MENU_TEXT = "Выберите каталог (workspace):";

export const DIALOGS_MENU_TEXT = "Диалоги текущего каталога:";

export const MODELS_MENU_TEXT = "Выберите модель:";
