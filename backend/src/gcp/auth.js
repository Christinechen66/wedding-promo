let cachedToken = null;

/**
 * Fetches a short-lived IAM access token from the Cloud Run metadata server
 * so Firestore and private GCS buckets work without external SDK dependencies.
 */
export async function getGcpAccessToken() {
  if (process.env.GCP_ACCESS_TOKEN) {
    return process.env.GCP_ACCESS_TOKEN.trim();
  }

  const now = Date.now();
  if (cachedToken && cachedToken.expiresAt - 60_000 > now) {
    return cachedToken.token;
  }

  const res = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    {
      headers: { "Metadata-Flavor": "Google" },
      signal: AbortSignal.timeout(3000)
    }
  );
  if (!res.ok) {
    throw new Error(`Metadata server token error: HTTP ${res.status}`);
  }
  const data = await res.json();
  cachedToken = {
    token: data.access_token,
    expiresAt: now + (Number(data.expires_in || 300) * 1000)
  };
  return cachedToken.token;
}
