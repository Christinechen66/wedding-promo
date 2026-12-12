import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(__dirname, "../..");

function loadLocalEnv() {
  const envPath = path.join(BACKEND_ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadLocalEnv();

function loadModelsRegistry() {
  const registryPath = path.join(BACKEND_ROOT, "config", "models.json");
  const raw = fs.readFileSync(registryPath, "utf8");
  return JSON.parse(raw);
}

export function getModelChain(registry = loadModelsRegistry()) {
  const primary = (process.env.MODEL_PRIMARY || registry.primary || "gemini-2.5-flash").trim();
  const envFallbacks = (process.env.MODEL_FALLBACKS || "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
  const backups = envFallbacks.length ? envFallbacks : (registry.backups || []);

  const seen = new Set();
  const orderedIds = [];
  for (const id of [primary, ...backups]) {
    if (id && !seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }

  return {
    primary,
    orderedModels: orderedIds.map(id => ({
      id,
      ...(registry.models?.[id] || {
        provider: "gemini",
        label: id,
        timeoutMs: 9000,
        temperature: 0.2,
        maxOutputTokens: 450,
        pricingPer1M: { inputUsd: 0, outputUsd: 0, thinkingUsd: 0 }
      })
    })),
    retryableHttpStatuses: new Set(registry.retryableHttpStatuses || [408, 429, 500, 502, 503, 504])
  };
}

export function getConfig() {
  const registry = loadModelsRegistry();
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "http://localhost:8080,http://127.0.0.1:5500")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);

  return {
    port: Number(process.env.PORT || 8080),
    allowedOrigins,
    geminiApiKey: (process.env.GEMINI_API_KEY || "").trim(),
    modelPlan: getModelChain(registry),
    storageMode: (process.env.LOG_STORAGE_MODE || (process.env.GCP_PROJECT_ID ? "firestore" : "local")).trim(),
    gcpProjectId: (process.env.GCP_PROJECT_ID || "").trim(),
    firestoreDatabase: (process.env.FIRESTORE_DATABASE || "(default)").trim(),
    gcsKnowledgeBucket: (process.env.GCS_KNOWLEDGE_BUCKET || "").trim(),
    gcsKnowledgeObject: (process.env.GCS_KNOWLEDGE_OBJECT || "venue-knowledge.json").trim(),
    gmailVenueEmail: (process.env.GMAIL_VENUE_EMAIL || "million.starlodge@gmail.com").trim(),
    gmailClientId: (process.env.GMAIL_OAUTH_CLIENT_ID || "").trim(),
    gmailClientSecret: (process.env.GMAIL_OAUTH_CLIENT_SECRET || "").trim(),
    gmailRefreshToken: (process.env.GMAIL_OAUTH_REFRESH_TOKEN || "").trim(),
    rateLimitMaxPerMin: Number(process.env.RATE_LIMIT_MAX_PER_MIN || 30)
  };
}
