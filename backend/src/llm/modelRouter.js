import { callGeminiProvider } from "./providers/geminiProvider.js";
import { validateModelResponse } from "./validator.js";

const PROVIDER_ADAPTERS = {
  gemini: callGeminiProvider
};

export function calculateEstimatedCostUsd(tokenUsage, pricingPer1M) {
  if (!tokenUsage || !pricingPer1M) return 0;
  const inputCost = ((tokenUsage.promptTokenCount || 0) / 1_000_000) * (pricingPer1M.inputUsd || 0);
  const outputCost = ((tokenUsage.candidatesTokenCount || 0) / 1_000_000) * (pricingPer1M.outputUsd || 0);
  const thinkingCost = ((tokenUsage.thoughtsTokenCount || 0) / 1_000_000) * (pricingPer1M.thinkingUsd || 0);
  return Number((inputCost + outputCost + thinkingCost).toFixed(7));
}

function sumTokenUsage(attempts) {
  return attempts.reduce(
    (acc, a) => {
      const t = a.tokenUsage || {};
      return {
        promptTokenCount: acc.promptTokenCount + (t.promptTokenCount || 0),
        candidatesTokenCount: acc.candidatesTokenCount + (t.candidatesTokenCount || 0),
        thoughtsTokenCount: acc.thoughtsTokenCount + (t.thoughtsTokenCount || 0),
        cachedContentTokenCount: acc.cachedContentTokenCount + (t.cachedContentTokenCount || 0),
        totalTokenCount: acc.totalTokenCount + (t.totalTokenCount || 0)
      };
    },
    {
      promptTokenCount: 0,
      candidatesTokenCount: 0,
      thoughtsTokenCount: 0,
      cachedContentTokenCount: 0,
      totalTokenCount: 0
    }
  );
}

/**
 * Executes the configured primary -> backup model chain.
 * Swapping or adding models only requires editing config/models.json or MODEL_PRIMARY / MODEL_FALLBACKS.
 */
export async function generateWithModelFallback({
  config,
  systemInstruction,
  contents,
  validEntriesMap
}) {
  const { primary, orderedModels, retryableHttpStatuses } = config.modelPlan;
  const attempts = [];
  let totalCostUsd = 0;

  for (let i = 0; i < orderedModels.length; i++) {
    const model = orderedModels[i];
    const adapter = PROVIDER_ADAPTERS[model.provider || "gemini"];
    if (!adapter) {
      attempts.push({
        model: model.id,
        status: "unsupported_provider",
        httpStatus: 500,
        latencyMs: 0,
        error: `No adapter for provider: ${model.provider}`
      });
      continue;
    }

    const startedAt = Date.now();
    try {
      const response = await adapter({
        apiKey: config.geminiApiKey,
        model,
        systemInstruction,
        contents
      });

      const latencyMs = Date.now() - startedAt;
      const attemptCost = calculateEstimatedCostUsd(response.tokenUsage, model.pricingPer1M);
      totalCostUsd += attemptCost;

      const validated = validateModelResponse(response.rawText, validEntriesMap);

      attempts.push({
        model: model.id,
        label: model.label,
        status: "ok",
        httpStatus: response.httpStatus,
        latencyMs,
        tokenUsage: response.tokenUsage,
        estimatedCostUsd: attemptCost
      });

      return {
        ok: true,
        validated,
        modelRequested: primary,
        modelUsed: model.id,
        modelLabel: model.label,
        fallbackUsed: i > 0,
        attempts,
        tokenUsage: {
          ...sumTokenUsage(attempts),
          estimatedCostUsd: Number(totalCostUsd.toFixed(7))
        }
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const attemptCost = calculateEstimatedCostUsd(err.tokenUsage, model.pricingPer1M);
      totalCostUsd += attemptCost;

      const isValidationError = err.message.startsWith("Model output");
      const canRetry = err.retryable === true ||
        isValidationError ||
        retryableHttpStatuses.has(Number(err.httpStatus));

      attempts.push({
        model: model.id,
        label: model.label,
        status: isValidationError ? "validation_failed" : "error",
        httpStatus: Number(err.httpStatus || 500),
        latencyMs,
        tokenUsage: err.tokenUsage || null,
        estimatedCostUsd: attemptCost,
        error: err.message
      });

      if (!canRetry) break;
    }
  }

  return {
    ok: false,
    validated: null,
    modelRequested: primary,
    modelUsed: null,
    modelLabel: null,
    fallbackUsed: attempts.length > 1,
    attempts,
    tokenUsage: {
      ...sumTokenUsage(attempts),
      estimatedCostUsd: Number(totalCostUsd.toFixed(7))
    }
  };
}
