import { access, constants, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { AppConfig } from "./types.js";

const workspaceSchema = z.object({
  alias: z.string().min(1),
  path: z.string().min(1),
});

const userSchema = z.object({
  id: z.number().int(),
  workspaces: z.array(z.string().min(1)).min(1),
});

const modelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

const storageSchema = z
  .object({
    dir: z.string().min(1).default("./data"),
    maxAgeDays: z.number().positive().default(5),
    maxSizeMb: z.number().positive().default(200),
  })
  .default({ dir: "./data", maxAgeDays: 5, maxSizeMb: 200 });

const cursorSchema = z
  .object({
    settingSources: z.array(z.string().min(1)).min(1).default(["project"]),
  })
  .default({ settingSources: ["project"] });

const appConfigSchema = z
  .object({
    users: z.array(userSchema).min(1),
    workspaces: z.array(workspaceSchema).min(1),
    models: z.array(modelSchema).min(1),
    defaultModelId: z.string().min(1),
    storage: storageSchema,
    cursor: cursorSchema,
  })
  .superRefine((data, ctx) => {
    if (!data.models.some((m) => m.id === data.defaultModelId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["defaultModelId"],
        message: `defaultModelId "${data.defaultModelId}" is not in models`,
      });
    }

    const aliases = data.workspaces.map((w) => w.alias);
    if (new Set(aliases).size !== aliases.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["workspaces"],
        message: "workspace aliases must be unique",
      });
    }

    const aliasSet = new Set(aliases);

    const userIds = data.users.map((u) => u.id);
    if (new Set(userIds).size !== userIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["users"],
        message: "user ids must be unique",
      });
    }

    for (let i = 0; i < data.users.length; i++) {
      const user = data.users[i];
      const userAliases = user.workspaces;
      if (new Set(userAliases).size !== userAliases.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["users", i, "workspaces"],
          message: "workspace aliases must be unique per user",
        });
      }
      for (let j = 0; j < userAliases.length; j++) {
        const alias = userAliases[j];
        if (!aliasSet.has(alias)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["users", i, "workspaces", j],
            message: `unknown workspace alias "${alias}"`,
          });
        }
      }
    }

    const modelIds = data.models.map((m) => m.id);
    if (new Set(modelIds).size !== modelIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["models"],
        message: "model ids must be unique",
      });
    }
  });

const secretsSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().min(1, "TELEGRAM_BOT_TOKEN is required"),
  CURSOR_API_KEY: z.string().min(1, "CURSOR_API_KEY is required"),
});

/** Runtime secrets from environment (never from YAML). */
export interface AppSecrets {
  telegramBotToken: string;
  cursorApiKey: string;
}

/** Validated config plus secrets loaded together at startup. */
export interface LoadConfigResult {
  config: AppConfig;
  secrets: AppSecrets;
}

function tryLoadDotEnv(cwd: string): void {
  const envPath = path.join(cwd, ".env");
  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: string }).code
        : undefined;
    if (code === "ENOENT") return;
    // Missing API on older Node — ignore; caller may export env another way.
    if (err instanceof TypeError) return;
    throw err;
  }
}

async function assertWorkspacePaths(
  workspaces: AppConfig["workspaces"],
  configDir: string,
): Promise<AppConfig["workspaces"]> {
  const resolved: AppConfig["workspaces"] = [];

  for (const ws of workspaces) {
    const absolutePath = path.isAbsolute(ws.path)
      ? ws.path
      : path.resolve(configDir, ws.path);

    try {
      await access(absolutePath, constants.R_OK);
      const info = await stat(absolutePath);
      if (!info.isDirectory()) {
        throw new Error(
          `workspace "${ws.alias}" path is not a directory: ${absolutePath}`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("not a directory")) {
        throw err;
      }
      throw new Error(
        `workspace "${ws.alias}" path does not exist or is not readable: ${absolutePath}`,
      );
    }

    resolved.push({ alias: ws.alias, path: absolutePath });
  }

  return resolved;
}

/**
 * Load YAML config + env secrets, validate with zod, and verify workspace paths.
 * Defaults to `./config.yaml` (or `CONFIG_PATH`). Optionally loads `.env` from cwd.
 */
export async function loadConfig(
  configPath = process.env.CONFIG_PATH ?? path.join(process.cwd(), "config.yaml"),
): Promise<LoadConfigResult> {
  const cwd = process.cwd();
  tryLoadDotEnv(cwd);

  const absoluteConfigPath = path.resolve(configPath);
  let rawText: string;
  try {
    rawText = await readFile(absoluteConfigPath, "utf8");
  } catch {
    throw new Error(`config file not found or unreadable: ${absoluteConfigPath}`);
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`invalid YAML in ${absoluteConfigPath}: ${message}`);
  }

  const configResult = appConfigSchema.safeParse(parsed);
  if (!configResult.success) {
    const details = configResult.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`invalid config: ${details}`);
  }

  const secretsResult = secretsSchema.safeParse({
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    CURSOR_API_KEY: process.env.CURSOR_API_KEY,
  });
  if (!secretsResult.success) {
    const details = secretsResult.error.issues
      .map((i) => i.message)
      .join("; ");
    throw new Error(`invalid environment: ${details}`);
  }

  const configDir = path.dirname(absoluteConfigPath);
  const workspaces = await assertWorkspacePaths(
    configResult.data.workspaces,
    configDir,
  );

  const storageDir = path.isAbsolute(configResult.data.storage.dir)
    ? configResult.data.storage.dir
    : path.resolve(configDir, configResult.data.storage.dir);

  const config: AppConfig = {
    ...configResult.data,
    workspaces,
    storage: {
      ...configResult.data.storage,
      dir: storageDir,
    },
  };

  return {
    config,
    secrets: {
      telegramBotToken: secretsResult.data.TELEGRAM_BOT_TOKEN,
      cursorApiKey: secretsResult.data.CURSOR_API_KEY,
    },
  };
}
