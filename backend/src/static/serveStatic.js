import fs from "node:fs/promises";
import path from "node:path";
import { existsSync } from "node:fs";
import { BACKEND_ROOT } from "../config/env.js";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2"
};

const EXACT_PUBLIC_FILES = new Map([
  ["/", { file: "index.html", cacheControl: "no-cache" }],
  ["/index.html", { file: "index.html", cacheControl: "no-cache" }],
  ["/robots.txt", { file: "robots.txt", cacheControl: "public, max-age=3600" }],
  ["/sitemap.xml", { file: "sitemap.xml", cacheControl: "public, max-age=3600" }]
]);

export function resolvePublicDir() {
  if (process.env.PUBLIC_DIR) {
    return path.resolve(process.env.PUBLIC_DIR);
  }
  const bundledPublic = path.join(BACKEND_ROOT, "public");
  if (existsSync(bundledPublic)) {
    return bundledPublic;
  }
  return path.resolve(BACKEND_ROOT, "..");
}

function resolveAllowedAsset(publicDir, pathname) {
  let targetPath = null;
  let cacheControl = "public, max-age=3600";

  const exact = EXACT_PUBLIC_FILES.get(pathname);
  if (exact) {
    targetPath = path.join(publicDir, exact.file);
    cacheControl = exact.cacheControl;
  } else if (pathname.startsWith("/assets/")) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname.slice(1));
    } catch {
      return null;
    }
    const assetsRoot = path.resolve(publicDir, "assets");
    const candidate = path.resolve(publicDir, decoded);
    if (!candidate.startsWith(assetsRoot + path.sep)) {
      return null;
    }
    targetPath = candidate;
  }

  if (!targetPath) return null;
  return { targetPath, cacheControl };
}

export async function tryServeStatic(req, res, pathname, publicDir) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return false;
  }

  const resolved = resolveAllowedAsset(publicDir, pathname);
  if (!resolved) return false;

  try {
    const stat = await fs.stat(resolved.targetPath);
    if (!stat.isFile()) return false;

    const ext = path.extname(resolved.targetPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    res.statusCode = 200;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", String(stat.size));
    res.setHeader("Cache-Control", resolved.cacheControl);
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.method === "HEAD") {
      res.end();
      return true;
    }

    const data = await fs.readFile(resolved.targetPath);
    res.end(data);
    return true;
  } catch {
    return false;
  }
}
