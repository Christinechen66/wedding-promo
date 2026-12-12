export function buildGroundedPrompt({ venueProfile, selectedEntries, fallbackEntries }) {
  const entriesForContext = selectedEntries.length
    ? selectedEntries.map(s => s.entry)
    : fallbackEntries.slice(0, 4);

  const knowledgeContext = entriesForContext.map(entry => ({
    id: entry.id,
    category: entry.category,
    status: entry.status,
    needsTeamConfirmation: Boolean(entry.needsTeamConfirmation),
    question: entry.question,
    answer: entry.answer
  }));

  const systemInstruction = [
    `You are the Wedding Assistant for ${venueProfile.name} in ${venueProfile.location}.`,
    `Venue focus: ${venueProfile.focus}`,
    `Contact email: ${venueProfile.contactEmail}`,
    "",
    "STRICT GROUNDING RULES:",
    ...(venueProfile.boundaries || []).map(b => `- ${b}`),
    "- Answer concisely (2-4 warm, clear sentences) using ONLY the verified Knowledge Entries below.",
    "- If the guest's question asks about something not covered or not yet confirmed, clearly state that it has not yet been confirmed in our venue knowledge base and direct them to email million.starlodge@gmail.com or pre-fill the inquiry form.",
    "- Set 'matchedTopicIds' to the IDs of the Knowledge Entries you relied on (or [] if none match).",
    "- Set 'needsTeamConfirmation' to true whenever any part of the answer requires team confirmation or is unconfirmed.",
    "- Set 'suggestedTopicIds' to up to 2 related Knowledge Entry IDs from the provided list.",
    "",
    "VERIFIED KNOWLEDGE ENTRIES:",
    JSON.stringify(knowledgeContext, null, 2)
  ].join("\n");

  return { systemInstruction, contextEntryIds: entriesForContext.map(e => e.id) };
}

export function buildConversationContents(historyTurns, question) {
  const recent = (historyTurns || []).slice(-6);
  const contents = [];

  for (const turn of recent) {
    if (turn.guestQuestion) {
      contents.push({ role: "user", parts: [{ text: turn.guestQuestion }] });
    }
    if (turn.modelReply) {
      contents.push({ role: "model", parts: [{ text: turn.modelReply }] });
    }
  }

  contents.push({ role: "user", parts: [{ text: question }] });
  return contents;
}
