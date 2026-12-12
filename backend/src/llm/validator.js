export function validateModelResponse(rawText, validEntriesMap) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Model output was not valid JSON");
  }

  if (!parsed || typeof parsed.reply !== "string" || !parsed.reply.trim()) {
    throw new Error("Model output missing non-empty 'reply'");
  }

  const reply = parsed.reply.trim().slice(0, 1500);
  const matchedTopicIds = Array.isArray(parsed.matchedTopicIds)
    ? parsed.matchedTopicIds.filter(id => typeof id === "string" && validEntriesMap.has(id)).slice(0, 3)
    : [];

  const suggestedTopicIds = Array.isArray(parsed.suggestedTopicIds)
    ? parsed.suggestedTopicIds
        .filter(id => typeof id === "string" && validEntriesMap.has(id) && !matchedTopicIds.includes(id))
        .slice(0, 2)
    : [];

  const primaryEntry = matchedTopicIds[0] ? validEntriesMap.get(matchedTopicIds[0]) : null;
  const needsTeamConfirmation = typeof parsed.needsTeamConfirmation === "boolean"
    ? parsed.needsTeamConfirmation
    : (primaryEntry ? Boolean(primaryEntry.needsTeamConfirmation) : true);

  return {
    reply,
    matchedTopicIds,
    needsTeamConfirmation,
    suggestedTopicIds
  };
}
