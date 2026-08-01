import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

/**
 * Append-only access log under `{storageDir}/access.log`.
 * Format: ISO timestamp, user_id, username (or `-`), allowed yes/no — tab-separated.
 */
export async function logAccess(
  storageDir: string,
  userId: number,
  username: string | undefined,
  allowed: boolean,
): Promise<void> {
  await mkdir(storageDir, { recursive: true });
  const logPath = path.join(storageDir, "access.log");
  const line = [
    new Date().toISOString(),
    String(userId),
    username && username.length > 0 ? username : "-",
    allowed ? "yes" : "no",
  ].join("\t");
  await appendFile(logPath, `${line}\n`, "utf8");
}
