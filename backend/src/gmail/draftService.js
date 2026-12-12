async function fetchGmailAccessToken(config) {
  const params = new URLSearchParams({
    client_id: config.gmailClientId,
    client_secret: config.gmailClientSecret,
    refresh_token: config.gmailRefreshToken,
    grant_type: "refresh_token"
  });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
    signal: AbortSignal.timeout(5000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gmail OAuth token refresh failed (${res.status}): ${errText}`);
  }
  const data = await res.json();
  return data.access_token;
}

function encodeBase64Url(str) {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function buildInquiryMime({ venueEmail, inquiry, conversation }) {
  const subject = `Wedding Inquiry Review: ${inquiry.name}${inquiry.preferredDate ? " · " + inquiry.preferredDate : ""}`;
  const transcriptLines = (conversation?.turns || [])
    .slice(-8)
    .map(t => `Guest: ${t.guestQuestion}\nAssistant (${t.modelUsed || "fallback"}): ${t.modelReply}`)
    .join("\n\n");

  const body = [
    "New wedding inquiry logged by Million Star Cloud Run backend.",
    "",
    `Inquiry ID: ${inquiry.inquiryId}`,
    `Guest / Couple: ${inquiry.name}`,
    `Reply Email: ${inquiry.email}`,
    `Preferred Date: ${inquiry.preferredDate || "Not specified"}`,
    `Estimated Guests: ${inquiry.estimatedGuests || "Not specified"}`,
    `Optional Two-Bedroom Cottage: ${inquiry.optionalTwoBedroomCottage ? "Yes" : "No"}`,
    `Optional Hospitality: ${inquiry.optionalHospitality ? "Yes" : "No"}`,
    "",
    "Guest Message:",
    inquiry.message || "(No message provided)",
    "",
    transcriptLines ? "--- Linked Wedding Assistant Transcript ---\n" + transcriptLines : ""
  ].filter(Boolean).join("\n");

  return [
    `To: ${venueEmail}`,
    `Reply-To: ${inquiry.email}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    body
  ].join("\r\n");
}

/**
 * Creates a review draft in the venue's Gmail Drafts folder using OAuth secrets
 * stored in Secret Manager (least-privilege https://www.googleapis.com/auth/gmail.compose scope).
 */
export async function createGmailReviewDraft(config, inquiry, conversation) {
  if (!config.gmailClientId || !config.gmailClientSecret || !config.gmailRefreshToken) {
    return { created: false, mode: "not_configured", draftId: null };
  }

  const accessToken = await fetchGmailAccessToken(config);
  const raw = encodeBase64Url(buildInquiryMime({
    venueEmail: config.gmailVenueEmail,
    inquiry,
    conversation
  }));

  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ message: { raw } }),
    signal: AbortSignal.timeout(6000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gmail draft creation failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  return {
    created: true,
    mode: "gmail_oauth",
    draftId: data.id || null
  };
}
