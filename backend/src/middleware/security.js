const rateBuckets = new Map();

export function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

export function checkRateLimit(ip, maxPerMinute) {
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (rateBuckets.get(ip) || []).filter(ts => ts > windowStart);

  if (timestamps.length >= maxPerMinute) {
    rateBuckets.set(ip, timestamps);
    return { allowed: false, remaining: 0 };
  }

  timestamps.push(now);
  rateBuckets.set(ip, timestamps);
  return { allowed: true, remaining: Math.max(0, maxPerMinute - timestamps.length) };
}

export function isOriginAllowed(origin, allowedOrigins, requestHost) {
  if (!origin) return true;
  if (requestHost) {
    try {
      if (new URL(origin).host === requestHost) return true;
    } catch {
      return false;
    }
  }
  return allowedOrigins.includes("*") || allowedOrigins.includes(origin);
}

export function applyCorsHeaders(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin, allowedOrigins, req.headers.host)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Max-Age", "3600");
}
