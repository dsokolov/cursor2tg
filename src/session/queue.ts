import type { MessageQueue } from "../types.js";

export interface QueueJob {
  text: string;
  chatId: number;
  userId: number;
}

export interface QueueStatus {
  length: number;
  busy: boolean;
}

export type QueueJobHandler = (
  job: QueueJob,
  signal: AbortSignal,
) => Promise<void>;

export interface SerialMessageQueueOptions {
  /** Called when an in-flight job is aborted (e.g. agentManager.cancel). */
  onAbortCurrent?: () => Promise<void>;
}

interface PendingEntry {
  job: QueueJob;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/**
 * Global serial FIFO queue. Jobs carry `userId` for ACL and scoped cancel.
 * `enqueue` resolves when the job finishes (or is drained by cancel).
 */
export class SerialMessageQueue implements MessageQueue {
  private readonly pending: PendingEntry[] = [];
  private busy = false;
  private currentAbort: AbortController | null = null;
  private currentUserId: number | null = null;
  private readonly handler: QueueJobHandler;
  private readonly onAbortCurrent?: () => Promise<void>;

  constructor(handler: QueueJobHandler, options?: SerialMessageQueueOptions) {
    this.handler = handler;
    this.onAbortCurrent = options?.onAbortCurrent;
  }

  get length(): number {
    return this.pending.length;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  getStatus(): QueueStatus {
    return { length: this.pending.length, busy: this.busy };
  }

  async enqueue(text: string, chatId: number, userId: number): Promise<void> {
    const job: QueueJob = { text, chatId, userId };
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ job, resolve, reject });
      void this.pump();
    });
  }

  /**
   * Drain this user's pending jobs. Abort in-flight only if it belongs to them.
   */
  async cancelForUser(userId: number): Promise<void> {
    const kept: PendingEntry[] = [];
    const drained: PendingEntry[] = [];
    for (const entry of this.pending) {
      if (entry.job.userId === userId) {
        drained.push(entry);
      } else {
        kept.push(entry);
      }
    }
    this.pending.length = 0;
    this.pending.push(...kept);
    for (const entry of drained) {
      entry.resolve();
    }

    if (this.currentUserId === userId && this.currentAbort) {
      this.currentAbort.abort();
      if (this.onAbortCurrent) {
        try {
          await this.onAbortCurrent();
        } catch {
          // best-effort
        }
      }
    }
  }

  /**
   * Drain all pending jobs and abort the in-flight handler (shutdown).
   */
  async cancelAll(): Promise<void> {
    const drained = this.pending.splice(0, this.pending.length);
    for (const entry of drained) {
      entry.resolve();
    }

    const abort = this.currentAbort;
    if (abort) {
      abort.abort();
    }

    if (this.onAbortCurrent) {
      try {
        await this.onAbortCurrent();
      } catch {
        // best-effort; /cancel also calls agentManager.cancel
      }
    }
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    const next = this.pending.shift();
    if (!next) return;

    this.busy = true;
    const ac = new AbortController();
    this.currentAbort = ac;
    this.currentUserId = next.job.userId;

    try {
      if (ac.signal.aborted) {
        next.resolve();
      } else {
        await this.handler(next.job, ac.signal);
        next.resolve();
      }
    } catch (err) {
      if (ac.signal.aborted) {
        next.resolve();
      } else {
        next.reject(err);
      }
    } finally {
      this.currentAbort = null;
      this.currentUserId = null;
      this.busy = false;
      void this.pump();
    }
  }
}
