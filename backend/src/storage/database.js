import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { BACKEND_ROOT } from "../config/env.js";
import { getGcpAccessToken } from "../gcp/auth.js";

const LOCAL_DATA_DIR = path.join(BACKEND_ROOT, ".data");

/* Firestore Value Encoder / Decoder (REST v1) */
function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("nullValue" in val) return null;
  if ("booleanValue" in val) return val.booleanValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("stringValue" in val) return val.stringValue;
  if ("timestampValue" in val) return val.timestampValue;
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(fromFirestoreValue);
  if ("mapValue" in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function firestoreDocUrl(config, documentPath) {
  const db = encodeURIComponent(config.firestoreDatabase || "(default)");
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(config.gcpProjectId)}/databases/${db}/documents/${documentPath}`;
}

async function firestoreSetDoc(config, collection, docId, data) {
  const token = await getGcpAccessToken();
  const url = firestoreDocUrl(config, `${collection}/${encodeURIComponent(docId)}`);
  const fields = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Firestore PATCH ${collection}/${docId} failed (${res.status}): ${errBody}`);
  }
}

async function firestoreGetDoc(config, collection, docId) {
  const token = await getGcpAccessToken();
  const url = firestoreDocUrl(config, `${collection}/${encodeURIComponent(docId)}`);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(4000)
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore GET ${collection}/${docId} failed (${res.status})`);
  const doc = await res.json();
  const out = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

/* Local JSON-file Store (dev / test fallback) */
async function readLocalJson(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeLocalJson(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

export function createSessionId() {
  return "sess_" + crypto.randomBytes(10).toString("hex");
}

export function createLogId() {
  return "log_" + Date.now().toString(36) + "_" + crypto.randomBytes(5).toString("hex");
}

export function createInquiryId() {
  return "inq_" + Date.now().toString(36) + "_" + crypto.randomBytes(5).toString("hex");
}

export function emitStructuredLog(severity, payload) {
  console.log(JSON.stringify({
    severity,
    timestamp: new Date().toISOString(),
    ...payload
  }));
}

export function createDatabase(config) {
  const useFirestore = config.storageMode === "firestore" && Boolean(config.gcpProjectId);

  return {
    mode: useFirestore ? "firestore" : "local",

    async getConversation(sessionId) {
      if (!sessionId) return null;
      if (useFirestore) {
        return firestoreGetDoc(config, "conversations", sessionId);
      }
      return readLocalJson(path.join(LOCAL_DATA_DIR, "conversations", `${sessionId}.json`), null);
    },

    async recordChatTurn(logEntry) {
      const { sessionId, logId, timestamp, guestQuestion, modelReply, modelUsed, tokenUsage } = logEntry;
      const dateKey = timestamp.slice(0, 10);

      if (useFirestore) {
        await firestoreSetDoc(config, "chat_logs", logId, logEntry);

        const existingConv = (await firestoreGetDoc(config, "conversations", sessionId)) || {
          sessionId,
          createdAt: timestamp,
          turns: [],
          totalTokenCount: 0,
          estimatedCostUsd: 0,
          linkedInquiryId: null
        };
        const updatedTurns = [
          ...(existingConv.turns || []),
          { logId, timestamp, guestQuestion, modelReply, modelUsed }
        ].slice(-20);

        await firestoreSetDoc(config, "conversations", sessionId, {
          ...existingConv,
          updatedAt: timestamp,
          turns: updatedTurns,
          totalTokenCount: (existingConv.totalTokenCount || 0) + (tokenUsage?.totalTokenCount || 0),
          estimatedCostUsd: Number(((existingConv.estimatedCostUsd || 0) + (tokenUsage?.estimatedCostUsd || 0)).toFixed(7))
        });

        const daily = (await firestoreGetDoc(config, "daily_usage", dateKey)) || {
          date: dateKey,
          totalRequests: 0,
          promptTokenCount: 0,
          candidatesTokenCount: 0,
          thoughtsTokenCount: 0,
          totalTokenCount: 0,
          estimatedCostUsd: 0,
          fallbackModelCount: 0,
          unmatchedCount: 0
        };
        await firestoreSetDoc(config, "daily_usage", dateKey, {
          date: dateKey,
          totalRequests: daily.totalRequests + 1,
          promptTokenCount: daily.promptTokenCount + (tokenUsage?.promptTokenCount || 0),
          candidatesTokenCount: daily.candidatesTokenCount + (tokenUsage?.candidatesTokenCount || 0),
          thoughtsTokenCount: daily.thoughtsTokenCount + (tokenUsage?.thoughtsTokenCount || 0),
          totalTokenCount: daily.totalTokenCount + (tokenUsage?.totalTokenCount || 0),
          estimatedCostUsd: Number((daily.estimatedCostUsd + (tokenUsage?.estimatedCostUsd || 0)).toFixed(7)),
          fallbackModelCount: daily.fallbackModelCount + (logEntry.fallbackUsed ? 1 : 0),
          unmatchedCount: daily.unmatchedCount + (logEntry.selectedKnowledgeIds?.length ? 0 : 1)
        });
      } else {
        await writeLocalJson(path.join(LOCAL_DATA_DIR, "chat_logs", `${logId}.json`), logEntry);

        const convPath = path.join(LOCAL_DATA_DIR, "conversations", `${sessionId}.json`);
        const existingConv = (await readLocalJson(convPath, null)) || {
          sessionId,
          createdAt: timestamp,
          turns: [],
          totalTokenCount: 0,
          estimatedCostUsd: 0,
          linkedInquiryId: null
        };
        existingConv.updatedAt = timestamp;
        existingConv.turns = [
          ...(existingConv.turns || []),
          { logId, timestamp, guestQuestion, modelReply, modelUsed }
        ].slice(-20);
        existingConv.totalTokenCount += tokenUsage?.totalTokenCount || 0;
        existingConv.estimatedCostUsd = Number((existingConv.estimatedCostUsd + (tokenUsage?.estimatedCostUsd || 0)).toFixed(7));
        await writeLocalJson(convPath, existingConv);

        const dailyPath = path.join(LOCAL_DATA_DIR, "daily_usage", `${dateKey}.json`);
        const daily = await readLocalJson(dailyPath, {
          date: dateKey,
          totalRequests: 0,
          promptTokenCount: 0,
          candidatesTokenCount: 0,
          thoughtsTokenCount: 0,
          totalTokenCount: 0,
          estimatedCostUsd: 0,
          fallbackModelCount: 0,
          unmatchedCount: 0
        });
        daily.totalRequests += 1;
        daily.promptTokenCount += tokenUsage?.promptTokenCount || 0;
        daily.candidatesTokenCount += tokenUsage?.candidatesTokenCount || 0;
        daily.thoughtsTokenCount += tokenUsage?.thoughtsTokenCount || 0;
        daily.totalTokenCount += tokenUsage?.totalTokenCount || 0;
        daily.estimatedCostUsd = Number((daily.estimatedCostUsd + (tokenUsage?.estimatedCostUsd || 0)).toFixed(7));
        if (logEntry.fallbackUsed) daily.fallbackModelCount += 1;
        if (!logEntry.selectedKnowledgeIds?.length) daily.unmatchedCount += 1;
        await writeLocalJson(dailyPath, daily);
      }

      // Single-line structured log for Google Cloud Logging (no email/name PII)
      emitStructuredLog("INFO", {
        event: "chat_turn",
        logId,
        sessionId,
        status: logEntry.status,
        guestQuestionLength: guestQuestion.length,
        selectedKnowledgeIds: logEntry.selectedKnowledgeIds,
        modelRequested: logEntry.modelRequested,
        modelUsed: logEntry.modelUsed,
        fallbackUsed: logEntry.fallbackUsed,
        validationPassed: logEntry.validationPassed,
        tokenUsage: logEntry.tokenUsage,
        latencyMs: logEntry.latencyMs
      });
    },

    async recordInquiry(inquiry) {
      if (useFirestore) {
        await firestoreSetDoc(config, "inquiries", inquiry.inquiryId, inquiry);
        if (inquiry.sessionId) {
          const conv = await firestoreGetDoc(config, "conversations", inquiry.sessionId);
          if (conv) {
            await firestoreSetDoc(config, "conversations", inquiry.sessionId, {
              ...conv,
              linkedInquiryId: inquiry.inquiryId,
              updatedAt: inquiry.createdAt
            });
          }
        }
      } else {
        await writeLocalJson(path.join(LOCAL_DATA_DIR, "inquiries", `${inquiry.inquiryId}.json`), inquiry);
        if (inquiry.sessionId) {
          const convPath = path.join(LOCAL_DATA_DIR, "conversations", `${inquiry.sessionId}.json`);
          const conv = await readLocalJson(convPath, null);
          if (conv) {
            conv.linkedInquiryId = inquiry.inquiryId;
            conv.updatedAt = inquiry.createdAt;
            await writeLocalJson(convPath, conv);
          }
        }
      }

      emitStructuredLog("INFO", {
        event: "inquiry_recorded",
        inquiryId: inquiry.inquiryId,
        sessionId: inquiry.sessionId || null,
        hasCottageInterest: Boolean(inquiry.optionalTwoBedroomCottage),
        hasHospitalityInterest: Boolean(inquiry.optionalHospitality),
        gmailDraftCreated: Boolean(inquiry.gmailDraft?.created)
      });
    }
  };
}
