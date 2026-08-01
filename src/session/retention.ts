import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { DialogRecord } from "../types.js";

export interface RetentionParams {
  storageDir: string;
  maxAgeDays: number;
  maxSizeMb: number;
  /** Never delete these dialogs, even if aged out or over size budget. */
  activeDialogIds: ReadonlySet<string> | readonly string[];
  /** Optional hook (e.g. Agent.delete) when a dialog file is removed. */
  onDeleteDialog?: (dialog: DialogRecord) => Promise<void>;
}

export interface RetentionResult {
  deletedIds: string[];
}

interface DialogFile {
  id: string;
  filePath: string;
  record: DialogRecord;
  sizeBytes: number;
  updatedAtMs: number;
}

function dialogsDir(storageDir: string): string {
  return path.join(storageDir, "dialogs");
}

function toActiveSet(
  activeDialogIds: RetentionParams["activeDialogIds"],
): Set<string> {
  return activeDialogIds instanceof Set
    ? activeDialogIds
    : new Set(activeDialogIds);
}

async function loadDialogFiles(storageDir: string): Promise<DialogFile[]> {
  const dir = dialogsDir(storageDir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT") return [];
    throw err;
  }

  const files: DialogFile[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const filePath = path.join(dir, name);
    try {
      const [raw, info] = await Promise.all([
        readFile(filePath, "utf8"),
        stat(filePath),
      ]);
      const record = JSON.parse(raw) as DialogRecord;
      if (!record?.id || !record.updatedAt) continue;
      const updatedAtMs = Date.parse(record.updatedAt);
      if (Number.isNaN(updatedAtMs)) continue;
      files.push({
        id: record.id,
        filePath,
        record,
        sizeBytes: info.size,
        updatedAtMs,
      });
    } catch {
      // Skip corrupt / unreadable entries.
    }
  }
  return files;
}

async function deleteDialogFile(
  file: DialogFile,
  onDeleteDialog?: (dialog: DialogRecord) => Promise<void>,
): Promise<void> {
  if (onDeleteDialog) {
    try {
      await onDeleteDialog(file.record);
    } catch {
      // Best-effort SDK cleanup; still remove local record.
    }
  }
  await unlink(file.filePath);
}

/**
 * GC dialog records by age (`maxAgeDays`) then by total size (`maxSizeMb`).
 * Never deletes active dialogs. Callable from `SessionStore.gc()`.
 */
export async function runRetention(
  params: RetentionParams,
): Promise<RetentionResult> {
  const {
    storageDir,
    maxAgeDays,
    maxSizeMb,
    onDeleteDialog,
  } = params;
  const activeDialogIds = toActiveSet(params.activeDialogIds);

  const files = await loadDialogFiles(storageDir);
  const deletedIds: string[] = [];
  const remaining = new Map(files.map((f) => [f.id, f]));

  const cutoffMs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

  for (const file of files) {
    if (activeDialogIds.has(file.id)) continue;
    if (file.updatedAtMs >= cutoffMs) continue;
    await deleteDialogFile(file, onDeleteDialog);
    remaining.delete(file.id);
    deletedIds.push(file.id);
  }

  const maxBytes = maxSizeMb * 1024 * 1024;
  let totalBytes = [...remaining.values()].reduce(
    (sum, f) => sum + f.sizeBytes,
    0,
  );

  if (totalBytes > maxBytes) {
    const victims = [...remaining.values()]
      .filter((f) => !activeDialogIds.has(f.id))
      .sort((a, b) => a.updatedAtMs - b.updatedAtMs);

    for (const file of victims) {
      if (totalBytes <= maxBytes) break;
      await deleteDialogFile(file, onDeleteDialog);
      remaining.delete(file.id);
      deletedIds.push(file.id);
      totalBytes -= file.sizeBytes;
    }
  }

  return { deletedIds };
}

/** List dialog JSON files (used by the session store). */
export async function listDialogFiles(
  storageDir: string,
): Promise<DialogRecord[]> {
  const files = await loadDialogFiles(storageDir);
  return files.map((f) => f.record);
}
