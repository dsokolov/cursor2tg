import {
  Agent,
  CursorAgentError,
  type Run,
  type SDKAgent,
  type SettingSource,
} from "@cursor/sdk";
import type { AgentManager, AppConfig, DialogRecord } from "../types.js";
import { resolveModel } from "./models.js";

const VALID_SETTING_SOURCES: ReadonlySet<string> = new Set<SettingSource>([
  "project",
  "user",
  "team",
  "mdm",
  "plugins",
  "all",
]);

/** Run started but failed mid-flight (`result.status === "error"`). */
export class CursorRunFailedError extends Error {
  readonly kind = "run" as const;
  readonly runId: string;
  readonly code?: string;

  constructor(message: string, runId: string, code?: string) {
    super(message);
    this.name = "CursorRunFailedError";
    this.runId = runId;
    this.code = code;
  }
}

/** Run was cancelled via `cancel()`. */
export class CursorCancelledError extends Error {
  readonly kind = "cancelled" as const;
  readonly runId: string;

  constructor(runId: string) {
    super("Run cancelled");
    this.name = "CursorCancelledError";
    this.runId = runId;
  }
}

export interface CursorAgentManagerOptions {
  apiKey: string;
  /** From `AppConfig.cursor.settingSources`; defaults to `["project"]`. */
  settingSources?: string[];
}

function normalizeSettingSources(sources: string[] | undefined): SettingSource[] {
  if (!sources?.length) return ["project"];
  const filtered = sources.filter((s): s is SettingSource =>
    VALID_SETTING_SOURCES.has(s),
  );
  return filtered.length > 0 ? filtered : ["project"];
}

/**
 * Local Cursor SDK agent manager: create / resume / send+wait / cancel / name refresh.
 * Dispose previous agent on dialog switch; call {@link CursorAgentManager.dispose} on shutdown.
 */
export class CursorAgentManager implements AgentManager {
  private readonly apiKey: string;
  private readonly settingSources: SettingSource[];

  private agent: SDKAgent | null = null;
  private activeDialogId: string | null = null;
  private cwd: string | null = null;
  private modelId: string | null = null;
  private currentRun: Run | null = null;

  constructor(options: CursorAgentManagerOptions) {
    this.apiKey = options.apiKey;
    this.settingSources = normalizeSettingSources(options.settingSources);
  }

  /**
   * Ensure a live agent handle for `dialog`.
   * - No `agentId` → `Agent.create` (local) and write `dialog.agentId`.
   * - Existing `agentId` → `Agent.resume` with model re-passed.
   * Switching dialogs disposes the previous agent.
   */
  async ensureDialog(
    dialog: DialogRecord,
    cwd: string,
    modelId: string,
  ): Promise<void> {
    dialog.modelId = modelId;

    // Same dialog already live — keep handle; model is re-passed on send.
    if (
      this.agent &&
      this.activeDialogId === dialog.id &&
      this.cwd === cwd
    ) {
      this.modelId = modelId;
      return;
    }

    await this.disposeAgent();

    const model = { id: modelId };

    try {
      if (dialog.agentId) {
        this.agent = await Agent.resume(dialog.agentId, {
          apiKey: this.apiKey,
          model,
          local: {
            cwd,
            settingSources: this.settingSources,
          },
        });
      } else {
        this.agent = await Agent.create({
          apiKey: this.apiKey,
          model,
          local: {
            cwd,
            settingSources: this.settingSources,
          },
        });
        dialog.agentId = this.agent.agentId;
      }
    } catch (err) {
      // Startup / config / auth failures — never executed a run.
      if (err instanceof CursorAgentError) throw err;
      throw err;
    }

    this.activeDialogId = dialog.id;
    this.cwd = cwd;
    this.modelId = modelId;
  }

  /**
   * Send `text` and wait for the terminal result.
   * Throws {@link CursorAgentError} if the run never started;
   * {@link CursorRunFailedError} if `result.status === "error"`;
   * {@link CursorCancelledError} if cancelled.
   */
  async runPrompt(dialog: DialogRecord, text: string): Promise<string> {
    if (!this.agent || this.activeDialogId !== dialog.id) {
      throw new Error(
        `runPrompt: agent not ready for dialog ${dialog.id}; call ensureDialog first`,
      );
    }

    const modelId = this.modelId ?? dialog.modelId;

    try {
      const run = await this.agent.send(text, {
        model: { id: modelId },
      });
      this.currentRun = run;

      const result = await run.wait();
      this.currentRun = null;

      if (result.status === "error") {
        throw new CursorRunFailedError(
          result.error?.message ?? "Agent run failed",
          result.id,
          result.error?.code,
        );
      }

      if (result.status === "cancelled") {
        throw new CursorCancelledError(result.id);
      }

      return result.result ?? "";
    } catch (err) {
      this.currentRun = null;
      if (
        err instanceof CursorRunFailedError ||
        err instanceof CursorCancelledError
      ) {
        throw err;
      }
      // send() / wait() threw before a terminal result — startup-class failure.
      if (err instanceof CursorAgentError) throw err;
      throw err;
    }
  }

  /** Cancel the in-flight run when the runtime supports it. */
  async cancel(): Promise<void> {
    const run = this.currentRun;
    if (!run) return;
    if (run.supports("cancel")) {
      await run.cancel();
    }
  }

  /**
   * Refresh dialog display name via `Agent.get`.
   * Mutates `dialog.name` when a name is available.
   */
  async refreshName(dialog: DialogRecord): Promise<string | null> {
    if (!dialog.agentId) return null;

    const cwd =
      this.activeDialogId === dialog.id && this.cwd ? this.cwd : undefined;

    try {
      const info = await Agent.get(dialog.agentId, {
        apiKey: this.apiKey,
        ...(cwd ? { cwd } : {}),
      });
      const name = info.name?.trim() ? info.name : null;
      if (name) dialog.name = name;
      return name;
    } catch (err) {
      if (err instanceof CursorAgentError) throw err;
      throw err;
    }
  }

  /** Dispose the live agent (dialog switch already does this; call on shutdown). */
  async dispose(): Promise<void> {
    await this.disposeAgent();
  }

  private async disposeAgent(): Promise<void> {
    const agent = this.agent;
    this.agent = null;
    this.activeDialogId = null;
    this.cwd = null;
    this.modelId = null;
    this.currentRun = null;

    if (!agent) return;
    try {
      await agent[Symbol.asyncDispose]();
    } catch {
      try {
        agent.close();
      } catch {
        // best-effort cleanup
      }
    }
  }
}

/** Create a manager from app config + API key. */
export function createCursorAgentManager(
  config: AppConfig,
  apiKey: string,
): CursorAgentManager {
  resolveModel(config, config.defaultModelId);

  return new CursorAgentManager({
    apiKey,
    settingSources: config.cursor.settingSources,
  });
}

export { CursorAgentError };
