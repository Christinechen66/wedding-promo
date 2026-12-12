const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    reply: { type: "STRING" },
    matchedTopicIds: {
      type: "ARRAY",
      items: { type: "STRING" }
    },
    needsTeamConfirmation: { type: "BOOLEAN" },
    suggestedTopicIds: {
      type: "ARRAY",
      items: { type: "STRING" }
    }
  },
  required: ["reply", "matchedTopicIds", "needsTeamConfirmation", "suggestedTopicIds"]
};

export async function callGeminiProvider({
  apiKey,
  model,
  systemInstruction,
  contents
}) {
  if (!apiKey) {
    const err = new Error("GEMINI_API_KEY is not configured");
    err.httpStatus = 503;
    err.retryable = false;
    throw err;
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.id)}:generateContent`;
  const payload = {
    systemInstruction: {
      parts: [{ text: systemInstruction }]
    },
    contents,
    generationConfig: {
      temperature: model.temperature ?? 0.2,
      maxOutputTokens: model.maxOutputTokens ?? 450,
      responseMimeType: "application/json",
      responseSchema: GEMINI_RESPONSE_SCHEMA
    }
  };

  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(model.timeoutMs || 9000)
    });
  } catch (networkErr) {
    const err = new Error(`Gemini request error: ${networkErr.message}`);
    err.httpStatus = networkErr.name === "TimeoutError" ? 504 : 503;
    err.retryable = true;
    throw err;
  }

  const data = await res.json().catch(() => ({}));
  const usage = data.usageMetadata || {};
  const tokenUsage = {
    promptTokenCount: Number(usage.promptTokenCount || 0),
    candidatesTokenCount: Number(usage.candidatesTokenCount || 0),
    thoughtsTokenCount: Number(usage.thoughtsTokenCount || 0),
    cachedContentTokenCount: Number(usage.cachedContentTokenCount || 0),
    totalTokenCount: Number(usage.totalTokenCount || 0)
  };

  if (!res.ok) {
    const errMsg = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(`Gemini API error (${res.status}): ${errMsg}`);
    err.httpStatus = res.status;
    err.tokenUsage = tokenUsage;
    throw err;
  }

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map(p => p.text || "").join("").trim();
  if (!rawText) {
    const err = new Error("Gemini returned empty response text");
    err.httpStatus = 502;
    err.retryable = true;
    err.tokenUsage = tokenUsage;
    throw err;
  }

  return { rawText, tokenUsage, httpStatus: res.status };
}
