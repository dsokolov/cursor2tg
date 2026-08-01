/** Stable contracts shared across modules (scaffold). */

export interface WorkspaceConfig {
  alias: string;
  path: string;
}

export interface UserConfig {
  id: number;
  workspaces: string[];
}

export interface ModelConfig {
  id: string;
  label: string;
}

export interface StorageConfig {
  dir: string;
  maxAgeDays: number;
  maxSizeMb: number;
}

export interface CursorConfig {
  settingSources: string[];
}

export interface AppConfig {
  users: UserConfig[];
  workspaces: WorkspaceConfig[];
  models: ModelConfig[];
  defaultModelId: string;
  storage: StorageConfig;
  cursor: CursorConfig;
}

export interface DialogRecord {
  id: string;
  ownerUserId: number;
  workspaceAlias: string;
  agentId: string | null;
  name: string | null;
  modelId: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionState {
  activeWorkspaceAlias: string | null;
  activeDialogId: string | null;
  activeModelId: string;
}

export interface AgentManager {
  ensureDialog(dialog: DialogRecord, cwd: string, modelId: string): Promise<void>;
  runPrompt(dialog: DialogRecord, text: string): Promise<string>;
  cancel(): Promise<void>;
  refreshName(dialog: DialogRecord): Promise<string | null>;
}

export interface SessionStore {
  listDialogs(userId: number, workspaceAlias: string): Promise<DialogRecord[]>;
  createDialog(
    userId: number,
    workspaceAlias: string,
    modelId: string,
  ): Promise<DialogRecord>;
  setActive(
    userId: number,
    partial: Partial<SessionState>,
  ): Promise<SessionState>;
  loadState(userId: number): Promise<SessionState>;
  saveAgentId(dialogId: string, agentId: string): Promise<void>;
  gc(): Promise<void>;
}

export interface MessageQueue {
  /** Enqueue user text. `chatId` and `userId` required for replies and ACL. */
  enqueue(text: string, chatId: number, userId: number): Promise<void>;
  /** Drain this user's pending jobs; abort in-flight only if it belongs to them. */
  cancelForUser(userId: number): Promise<void>;
  /** Drain all jobs and abort in-flight (shutdown). */
  cancelAll(): Promise<void>;
}
