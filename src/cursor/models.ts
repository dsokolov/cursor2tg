import type { ModelSelection } from "@cursor/sdk";
import type { AppConfig, ModelConfig } from "../types.js";

/**
 * Resolve a model id/label from AppConfig.
 * Looks up `modelId` in `config.models`; falls back to `defaultModelId`.
 */
export function resolveModel(config: AppConfig, modelId: string): ModelConfig {
  const exact = config.models.find((m) => m.id === modelId);
  if (exact) return exact;

  const fallback = config.models.find((m) => m.id === config.defaultModelId);
  if (fallback) return fallback;

  throw new Error(
    `Unknown model "${modelId}" and defaultModelId "${config.defaultModelId}" is not in config.models`,
  );
}

/** Build an SDK `ModelSelection` from a resolved model config. */
export function toModelSelection(model: ModelConfig): ModelSelection {
  return { id: model.id };
}
