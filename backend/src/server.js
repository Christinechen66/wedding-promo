import http from "node:http";
import { getConfig } from "./config/env.js";
import { loadKnowledgeStore, getPublicFaqEntries, getAssistantEntries } from "./knowledge/store.js";
import { selectKnowledgeForQuestion } from "./knowledge/selector.js";
import { buildGroundedPrompt, buildConversationContents } from "./llm/promptBuilder.js";
import { generateWithModelFallback } from "./llm/modelRouter.js";
import {
  createDatabase,
  createSessionId,
  createLogId,
  createInquiryId,
  emitStructuredLog
} from "./storage/database.js";
import { createGmailReviewDraft } from "./gmail/draftService.js";
import { getClientIp, checkRateLimit, isOriginAllowed, applyCorsHeaders } from "./middleware/security.js";
import { resolvePublicDir, tryServeStatic } from "./static/serveStatic.js";

const MAX_BODY_BYTES = 32 * 1024;

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      throw new Error("Request body too large");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function detectSmallTalk(question) {
  const clean = question.toLowerCase().trim().replace(/[!.,?]+/g, "");
  if (/^(hi|hello|hey|greetings)(\s+(there|everyone|team|assistant))?$/.test(clean) ||
      /^good\s+(morning|afternoon|evening)$/.test(clean)) {
    return "Hello! I’m the Million Star Wedding Assistant. Ask me about our mountain-view grass setting, the optional two-bedroom cottage, catering & suppliers, weather plans, or how to check availability.";
  }
  if (/^(thanks|thank you|thx|cheers|appreciate it|got it|ok|okay)(\s+(so much|very much|a lot|team))?$/.test(clean)) {
    return "You’re very welcome! If you have any other guest or planning questions, feel free to ask — or send your details to our team anytime.";
  }
  return null;
}

function buildKnowledgeFallbackReply(selected, validEntriesMap) {
  if (selected.length) {
    const primary = selected[0].entry;
    const secondary = selected[1]?.entry;
    const relatedIds = [];
    if (secondary && secondary.id !== primary.id) relatedIds.push(secondary.id);
    for (const rel of primary.related || []) {
      if (validEntriesMap.has(rel) && !relatedIds.includes(rel)) relatedIds.push(rel);
    }
    return {
      reply: primary.answer,
      matchedTopicIds: [primary.id],
      needsTeamConfirmation: Boolean(primary.needsTeamConfirmation),
      suggestedTopicIds: relatedIds.slice(0, 2)
    };
  }
  return {
    reply: "That specific detail has not yet been confirmed in our venue knowledge base. Please send your question directly to our team at million.starlodge@gmail.com or pre-fill the inquiry form below.",
    matchedTopicIds: [],
    needsTeamConfirmation: true,
    suggestedTopicIds: ["setting", "cottage", "booking"].filter(id => validEntriesMap.has(id)).slice(0, 2)
  };
}

function formatTopicsMetadata(topicIds, entriesMap) {
  return (topicIds || [])
    .map(id => entriesMap.get(id))
    .filter(Boolean)
    .map(entry => ({
      id: entry.id,
      category: entry.category,
      shortTitle: entry.shortTitle,
      status: entry.status,
      question: entry.question,
      needsTeamConfirmation: Boolean(entry.needsTeamConfirmation)
    }));
}

async function handleFaq(req, res, config) {
  const store = await loadKnowledgeStore(config);
  const items = getPublicFaqEntries(store);
  const categories = ["All Topics", ...new Set(items.map(i => i.category))];
  res.setHeader("Cache-Control", "public, max-age=60");
  sendJson(res, 200, {
    venueName: store.venueProfile?.name || "Million Star Mountain Weddings",
    categories,
    items
  });
}

async function handleChat(req, res, config, db) {
  const reqStart = Date.now();
  const ip = getClientIp(req);
  const rate = checkRateLimit(ip, config.rateLimitMaxPerMin);
  if (!rate.allowed) {
    return sendJson(res, 429, { error: "Too many questions sent. Please wait a minute and try again." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON request body." });
  }

  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question || question.length > 500) {
    return sendJson(res, 400, { error: "Question must be between 1 and 500 characters." });
  }

  const requestedSession = typeof body.sessionId === "string" && /^sess_[a-f0-9]{10,32}$/.test(body.sessionId)
    ? body.sessionId
    : null;
  const sessionId = requestedSession || createSessionId();
  const logId = createLogId();
  const timestamp = new Date().toISOString();

  const store = await loadKnowledgeStore(config);
  const assistantEntries = getAssistantEntries(store);
  const validEntriesMap = new Map(assistantEntries.map(e => [e.id, e]));

  const smallTalkReply = detectSmallTalk(question);
  if (smallTalkReply) {
    const logEntry = {
      logId,
      sessionId,
      timestamp,
      guestQuestion: question,
      historyTurnsUsed: 0,
      selectedKnowledgeIds: [],
      knowledgeSelectionMethod: "small_talk",
      modelRequested: null,
      modelUsed: "small_talk",
      fallbackUsed: false,
      attempts: [],
      modelReply: smallTalkReply,
      category: null,
      needsTeamConfirmation: false,
      validationPassed: true,
      status: "small_talk",
      latencyMs: { total: Date.now() - reqStart, llm: 0 },
      tokenUsage: {
        promptTokenCount: 0,
        candidatesTokenCount: 0,
        thoughtsTokenCount: 0,
        cachedContentTokenCount: 0,
        totalTokenCount: 0,
        estimatedCostUsd: 0
      },
      linkedInquiryId: null
    };
    await db.recordChatTurn(logEntry);
    return sendJson(res, 200, {
      sessionId,
      logId,
      reply: smallTalkReply,
      primaryTopic: null,
      needsTeamConfirmation: false,
      suggestedTopics: [],
      modelUsed: "small_talk",
      fallbackUsed: false
    });
  }

  const existingConv = await db.getConversation(sessionId);
  const historyTurns = existingConv?.turns || [];
  const selected = selectKnowledgeForQuestion(question, assistantEntries, 5);
  const { systemInstruction } = buildGroundedPrompt({
    venueProfile: store.venueProfile,
    selectedEntries: selected,
    fallbackEntries: assistantEntries
  });
  const contents = buildConversationContents(historyTurns, question);

  const llmStart = Date.now();
  const routerResult = await generateWithModelFallback({
    config,
    systemInstruction,
    contents,
    validEntriesMap
  });
  const llmLatencyMs = Date.now() - llmStart;

  const usingKnowledgeFallback = !routerResult.ok;
  const finalPayload = routerResult.ok
    ? routerResult.validated
    : buildKnowledgeFallbackReply(selected, validEntriesMap);

  const primaryEntry = finalPayload.matchedTopicIds[0]
    ? validEntriesMap.get(finalPayload.matchedTopicIds[0])
    : null;

  const logEntry = {
    logId,
    sessionId,
    timestamp,
    guestQuestion: question,
    historyTurnsUsed: Math.min(historyTurns.length, 6),
    selectedKnowledgeIds: selected.map(s => s.entry.id),
    knowledgeSelectionMethod: "weighted_keyword_phrase",
    modelRequested: routerResult.modelRequested,
    modelUsed: usingKnowledgeFallback ? "knowledge_fallback" : routerResult.modelUsed,
    fallbackUsed: routerResult.fallbackUsed || usingKnowledgeFallback,
    attempts: routerResult.attempts,
    modelReply: finalPayload.reply,
    matchedTopicIds: finalPayload.matchedTopicIds,
    category: primaryEntry?.category || null,
    needsTeamConfirmation: finalPayload.needsTeamConfirmation,
    validationPassed: routerResult.ok,
    status: routerResult.ok ? "ok" : "knowledge_fallback",
    latencyMs: {
      total: Date.now() - reqStart,
      llm: llmLatencyMs
    },
    tokenUsage: routerResult.tokenUsage,
    linkedInquiryId: existingConv?.linkedInquiryId || null
  };

  await db.recordChatTurn(logEntry);

  sendJson(res, 200, {
    sessionId,
    logId,
    reply: finalPayload.reply,
    primaryTopic: primaryEntry
      ? {
          id: primaryEntry.id,
          category: primaryEntry.category,
          shortTitle: primaryEntry.shortTitle,
          status: primaryEntry.status
        }
      : null,
    needsTeamConfirmation: finalPayload.needsTeamConfirmation,
    suggestedTopics: formatTopicsMetadata(finalPayload.suggestedTopicIds, validEntriesMap),
    modelUsed: logEntry.modelUsed,
    fallbackUsed: logEntry.fallbackUsed
  });
}

async function handleInquiry(req, res, config, db) {
  const ip = getClientIp(req);
  const rate = checkRateLimit(ip, 10);
  if (!rate.allowed) {
    return sendJson(res, 429, { error: "Too many inquiry requests. Please try again shortly." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON request body." });
  }

  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  const email = typeof body.email === "string" ? body.email.trim().slice(0, 200) : "";
  if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return sendJson(res, 400, { error: "Please provide a valid name and email address." });
  }

  const sessionId = typeof body.sessionId === "string" && /^sess_[a-f0-9]{10,32}$/.test(body.sessionId)
    ? body.sessionId
    : null;

  const inquiry = {
    inquiryId: createInquiryId(),
    createdAt: new Date().toISOString(),
    sessionId,
    name,
    email,
    preferredDate: typeof body.preferred_date === "string" ? body.preferred_date.trim().slice(0, 40) : "",
    estimatedGuests: body.estimated_guests ? String(body.estimated_guests).trim().slice(0, 20) : "",
    optionalTwoBedroomCottage: Boolean(body.optional_two_bedroom_cottage),
    optionalHospitality: Boolean(body.optional_hospitality),
    message: typeof body.message === "string" ? body.message.trim().slice(0, 4000) : "",
    gmailDraft: { created: false, mode: "pending", draftId: null }
  };

  const conversation = sessionId ? await db.getConversation(sessionId) : null;
  try {
    inquiry.gmailDraft = await createGmailReviewDraft(config, inquiry, conversation);
  } catch (err) {
    emitStructuredLog("WARNING", {
      event: "gmail_draft_error",
      inquiryId: inquiry.inquiryId,
      error: err.message
    });
    inquiry.gmailDraft = { created: false, mode: "error", draftId: null };
  }

  await db.recordInquiry(inquiry);

  sendJson(res, 201, {
    inquiryId: inquiry.inquiryId,
    saved: true,
    gmailDraftCreated: Boolean(inquiry.gmailDraft?.created)
  });
}

export function startServer() {
  const config = getConfig();
  const db = createDatabase(config);
  const publicDir = resolvePublicDir();

  const server = http.createServer(async (req, res) => {
    applyCorsHeaders(req, res, config.allowedOrigins);

    if (req.method === "OPTIONS") {
      if (!isOriginAllowed(req.headers.origin, config.allowedOrigins, req.headers.host)) {
        return sendJson(res, 403, { error: "Origin not allowed" });
      }
      res.statusCode = 204;
      return res.end();
    }

    if (req.headers.origin && !isOriginAllowed(req.headers.origin, config.allowedOrigins, req.headers.host)) {
      return sendJson(res, 403, { error: "Origin not allowed" });
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    try {
      if (req.method === "GET" && url.pathname === "/healthz") {
        return sendJson(res, 200, {
          status: "ok",
          storageMode: db.mode,
          primaryModel: config.modelPlan.primary,
          backupModels: config.modelPlan.orderedModels.slice(1).map(m => m.id),
          geminiConfigured: Boolean(config.geminiApiKey),
          gmailConfigured: Boolean(config.gmailClientId && config.gmailClientSecret && config.gmailRefreshToken)
        });
      }

      if (req.method === "GET" && url.pathname === "/api/faq") {
        return await handleFaq(req, res, config);
      }

      if (req.method === "POST" && url.pathname === "/api/chat") {
        return await handleChat(req, res, config, db);
      }

      if (req.method === "POST" && url.pathname === "/api/inquiries") {
        return await handleInquiry(req, res, config, db);
      }

      if (await tryServeStatic(req, res, url.pathname, publicDir)) {
        return;
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      emitStructuredLog("ERROR", {
        event: "unhandled_request_error",
        path: url.pathname,
        method: req.method,
        error: err.message
      });
      return sendJson(res, 500, { error: "Internal server error" });
    }
  });

  server.listen(config.port, () => {
    emitStructuredLog("INFO", {
      event: "server_started",
      port: config.port,
      storageMode: db.mode,
      publicDir,
      primaryModel: config.modelPlan.primary,
      backupModels: config.modelPlan.orderedModels.slice(1).map(m => m.id)
    });
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
