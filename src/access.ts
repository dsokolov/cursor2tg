import type { AppConfig, UserConfig, WorkspaceConfig } from "./types.js";

/** Look up a configured Telegram user, or `undefined` if not allowlisted. */
export function findUser(
  config: AppConfig,
  userId: number,
): UserConfig | undefined {
  return config.users.find((u) => u.id === userId);
}

/** Whether the Telegram user is in the allowlist. */
export function isAllowedUser(config: AppConfig, userId: number): boolean {
  return findUser(config, userId) !== undefined;
}

/** Workspaces the user may access (order matches global `workspaces`). */
export function userAllowedWorkspaces(
  config: AppConfig,
  userId: number,
): WorkspaceConfig[] {
  const user = findUser(config, userId);
  if (!user) return [];
  const allowed = new Set(user.workspaces);
  return config.workspaces.filter((w) => allowed.has(w.alias));
}

/** Whether the user may use the given workspace alias. */
export function canAccessWorkspace(
  config: AppConfig,
  userId: number,
  alias: string,
): boolean {
  const user = findUser(config, userId);
  return user !== undefined && user.workspaces.includes(alias);
}
