import fs from "node:fs/promises";
import path from "node:path";
import { BACKEND_ROOT } from "../config/env.js";
import { getGcpAccessToken } from "../gcp/auth.js";

const CACHE_TTL_MS = 60_000;
let cachedKnowledge = null;
let cachedAt = 0;

async function loadFromLocalSeed() {
  const filePath = path.join(BACKEND_ROOT, "knowledge", "venue-knowledge.json");
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function loadFromPrivateGcs(bucket, objectName) {
  const token = await getGcpAccessToken();
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objectName)}?alt=media`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) {
    throw new Error(`GCS knowledge fetch failed: HTTP ${res.status}`);
  }
  return res.json();
}

export async function loadKnowledgeStore(config) {
  const now = Date.now();
  if (cachedKnowledge && now - cachedAt < CACHE_TTL_MS) {
    return cachedKnowledge;
  }

  let data;
  if (config.gcsKnowledgeBucket) {
    try {
      data = await loadFromPrivateGcs(config.gcsKnowledgeBucket, config.gcsKnowledgeObject);
    } catch (err) {
      console.warn(JSON.stringify({
        severity: "WARNING",
        event: "gcs_knowledge_fallback_to_seed",
        error: err.message
      }));
      data = await loadFromLocalSeed();
    }
  } else {
    data = await loadFromLocalSeed();
  }

  cachedKnowledge = data;
  cachedAt = now;
  return data;
}

export function getPublicFaqEntries(store) {
  return (store.entries || [])
    .filter(entry => entry.visibility === "public_faq")
    .map(entry => ({
      id: entry.id,
      category: entry.category,
      shortTitle: entry.shortTitle,
      status: entry.status,
      needsTeamConfirmation: Boolean(entry.needsTeamConfirmation),
      question: entry.question,
      answer: entry.answer,
      related: entry.related || []
    }));
}

export function getAssistantEntries(store) {
  return (store.entries || []).filter(
    entry => entry.visibility === "public_faq" || entry.visibility === "assistant_only"
  );
}
