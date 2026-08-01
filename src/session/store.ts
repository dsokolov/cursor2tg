import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  DialogRecord,
  SessionState,
  SessionStore,
  StorageConfig,
  UserConfig,
} from "../types.js";
import { listDialogFiles, runRetention } from "./retention.js";

export interface FileSessionStoreOptions {
  storage: StorageConfig;
  defaultModelId: string;
  /** Optional hook when GC deletes a dialog (e.g. Agent.delete). */
  onDeleteDialog?: (dialog: DialogRecord) => Promise<void>;
}

type LegacyDialogRecord = Omit<DialogRecord, "ownerUserId"> & {
  ownerUserId?: number;
};

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(tmp, filePath);
}

function defaultState(defaultModelId: string): SessionState {
  return {
    activeWorkspaceAlias: null,
    activeDialogId: null,
    activeModelId: defaultModelId,
  };
}

function isEnoent(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

/** Disk-backed session store: `{storageDir}/states/{userId}.json` + `dialogs/{id}.json`. */
export class FileSessionStore implements SessionStore {
  private readonly storageDir: string;
  private readonly maxAgeDays: number;
  private readonly maxSizeMb: number;
  private readonly defaultModelId: string;
  private readonly onDeleteDialog?: (dialog: DialogRecord) => Promise<void>;
  private readonly statesDir: string;
  private readonly dialogsDir: string;
  private readonly legacyStatePath: string;

  constructor(options: FileSessionStoreOptions) {
    this.storageDir = options.storage.dir;
    this.maxAgeDays = options.storage.maxAgeDays;
    this.maxSizeMb = options.storage.maxSizeMb;
    this.defaultModelId = options.defaultModelId;
    this.onDeleteDialog = options.onDeleteDialog;
    this.statesDir = path.join(this.storageDir, "states");
    this.dialogsDir = path.join(this.storageDir, "dialogs");
    this.legacyStatePath = path.join(this.storageDir, "state.json");
  }

  private statePath(userId: number): string {
    return path.join(this.statesDir, `${userId}.json`);
  }

  private dialogPath(dialogId: string): string {
    return path.join(this.dialogsDir, `${dialogId}.json`);
  }

  async ensureDirs(): Promise<void> {
    await mkdir(this.dialogsDir, { recursive: true });
    await mkdir(this.statesDir, { recursive: true });
  }

  /**
   * One-time migration from legacy `state.json` and dialogs without `ownerUserId`.
   * Call once at startup after `ensureDirs()`.
   */
  async migrateLegacy(users: UserConfig[]): Promise<void> {
    await this.ensureDirs();
    if (users.length === 0) return;

    let stateNames: string[];
    try {
      stateNames = await readdir(this.statesDir);
    } catch (err) {
      if (!isEnoent(err)) throw err;
      stateNames = [];
    }
    const hasStates = stateNames.some((n) => n.endsWith(".json"));

    if (!hasStates) {
      try {
        const raw = await readFile(this.legacyStatePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<SessionState>;
        const state: SessionState = {
          activeWorkspaceAlias: parsed.activeWorkspaceAlias ?? null,
          activeDialogId: parsed.activeDialogId ?? null,
          activeModelId: parsed.activeModelId ?? this.defaultModelId,
        };
        await writeJsonAtomic(this.statePath(users[0].id), state);
        await rename(
          this.legacyStatePath,
          `${this.legacyStatePath}.migrated`,
        );
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
    }

    if (users.length === 1) {
      const ownerUserId = users[0].id;
      const all = await listDialogFiles(this.storageDir);
      for (const dialog of all) {
        const legacy = dialog as LegacyDialogRecord;
        if (legacy.ownerUserId !== undefined) continue;
        const next: DialogRecord = { ...dialog, ownerUserId };
        await this.writeDialog(next);
      }
    }
  }

  /** Load session state from disk (creates defaults if missing). */
  async loadState(userId: number): Promise<SessionState> {
    await this.ensureDirs();
    try {
      const raw = await readFile(this.statePath(userId), "utf8");
      const parsed = JSON.parse(raw) as Partial<SessionState>;
      return {
        activeWorkspaceAlias: parsed.activeWorkspaceAlias ?? null,
        activeDialogId: parsed.activeDialogId ?? null,
        activeModelId: parsed.activeModelId ?? this.defaultModelId,
      };
    } catch (err) {
      if (isEnoent(err)) {
        const state = defaultState(this.defaultModelId);
        await this.saveState(userId, state);
        return state;
      }
      throw err;
    }
  }

  /** Persist full session state for a user. */
  async saveState(userId: number, state: SessionState): Promise<void> {
    await this.ensureDirs();
    await writeJsonAtomic(this.statePath(userId), state);
  }

  async getDialog(dialogId: string): Promise<DialogRecord | null> {
    try {
      const raw = await readFile(this.dialogPath(dialogId), "utf8");
      return JSON.parse(raw) as DialogRecord;
    } catch (err) {
      if (isEnoent(err)) return null;
      throw err;
    }
  }

  private async writeDialog(record: DialogRecord): Promise<void> {
    await this.ensureDirs();
    await writeJsonAtomic(this.dialogPath(record.id), record);
  }

  async listDialogs(
    userId: number,
    workspaceAlias: string,
  ): Promise<DialogRecord[]> {
    await this.ensureDirs();
    const all = await listDialogFiles(this.storageDir);
    return all
      .filter(
        (d) =>
          d.workspaceAlias === workspaceAlias &&
          (d as LegacyDialogRecord).ownerUserId === userId,
      )
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  async createDialog(
    userId: number,
    workspaceAlias: string,
    modelId: string,
  ): Promise<DialogRecord> {
    const now = new Date().toISOString();
    const record: DialogRecord = {
      id: randomUUID(),
      ownerUserId: userId,
      workspaceAlias,
      agentId: null,
      name: null,
      modelId,
      createdAt: now,
      updatedAt: now,
    };
    await this.writeDialog(record);
    return record;
  }

  async setActive(
    userId: number,
    partial: Partial<SessionState>,
  ): Promise<SessionState> {
    const current = await this.loadState(userId);
    const next: SessionState = {
      activeWorkspaceAlias:
        partial.activeWorkspaceAlias !== undefined
          ? partial.activeWorkspaceAlias
          : current.activeWorkspaceAlias,
      activeDialogId:
        partial.activeDialogId !== undefined
          ? partial.activeDialogId
          : current.activeDialogId,
      activeModelId:
        partial.activeModelId !== undefined
          ? partial.activeModelId
          : current.activeModelId,
    };
    await this.saveState(userId, next);
    return next;
  }

  async saveAgentId(dialogId: string, agentId: string): Promise<void> {
    const dialog = await this.getDialog(dialogId);
    if (!dialog) {
      throw new Error(`dialog not found: ${dialogId}`);
    }
    dialog.agentId = agentId;
    dialog.updatedAt = new Date().toISOString();
    await this.writeDialog(dialog);
  }

  /** Update dialog display name from Cursor agent metadata. */
  async updateName(dialogId: string, name: string | null): Promise<DialogRecord> {
    const dialog = await this.getDialog(dialogId);
    if (!dialog) {
      throw new Error(`dialog not found: ${dialogId}`);
    }
    dialog.name = name;
    dialog.updatedAt = new Date().toISOString();
    await this.writeDialog(dialog);
    return dialog;
  }

  /** Persist model selection for a dialog. */
  async updateModel(dialogId: string, modelId: string): Promise<DialogRecord> {
    const dialog = await this.getDialog(dialogId);
    if (!dialog) {
      throw new Error(`dialog not found: ${dialogId}`);
    }
    dialog.modelId = modelId;
    dialog.updatedAt = new Date().toISOString();
    await this.writeDialog(dialog);
    return dialog;
  }

  private async collectActiveDialogIds(): Promise<Set<string>> {
    await this.ensureDirs();
    const ids = new Set<string>();
    let names: string[];
    try {
      names = await readdir(this.statesDir);
    } catch (err) {
      if (isEnoent(err)) return ids;
      throw err;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const raw = await readFile(path.join(this.statesDir, name), "utf8");
        const parsed = JSON.parse(raw) as Partial<SessionState>;
        if (parsed.activeDialogId) ids.add(parsed.activeDialogId);
      } catch {
        // Skip corrupt state files.
      }
    }
    return ids;
  }

  async gc(): Promise<void> {
    const activeDialogIds = await this.collectActiveDialogIds();
    const result = await runRetention({
      storageDir: this.storageDir,
      maxAgeDays: this.maxAgeDays,
      maxSizeMb: this.maxSizeMb,
      activeDialogIds,
      onDeleteDialog: this.onDeleteDialog,
    });

    if (result.deletedIds.length === 0) return;

    const deleted = new Set(result.deletedIds);
    let names: string[];
    try {
      names = await readdir(this.statesDir);
    } catch (err) {
      if (isEnoent(err)) return;
      throw err;
    }

    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const userId = Number.parseInt(name.replace(/\.json$/, ""), 10);
      if (Number.isNaN(userId)) continue;
      const state = await this.loadState(userId);
      if (state.activeDialogId && deleted.has(state.activeDialogId)) {
        await this.setActive(userId, { activeDialogId: null });
      }
    }
  }
}
