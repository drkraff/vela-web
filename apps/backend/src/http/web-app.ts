import fs from "node:fs";
import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";

const API_PREFIXES = [
  "/auth",
  "/onboarding",
  "/catalog",
  "/quotes",
  "/rate-card",
  "/voice",
  "/q",
  "/feedback",
  "/health",
  "/ready",
];

export function isApiPath(reqPath: string): boolean {
  return API_PREFIXES.some(
    (prefix) => reqPath === prefix || reqPath.startsWith(`${prefix}/`),
  );
}

/**
 * Optional CORS for split-origin dev (e.g. Vite localhost:5173) or separate
 * frontend hosting. Same-origin production deploys need no CORS_ORIGIN env var.
 */
export const PWA_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' data:; font-src 'self' data:; worker-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'";

export const CORS_WILDCARD_IGNORED_MSG = "cors_wildcard_ignored_in_production";

export function applyCors(
  app: Express,
  corsOriginRaw: string | undefined,
  nodeEnv: string | undefined = process.env["NODE_ENV"],
  warn?: (msg: string) => void,
): void {
  const rawAllowed = (corsOriginRaw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (nodeEnv === "production" && rawAllowed.includes("*")) {
    warn?.(CORS_WILDCARD_IGNORED_MSG);
  }
  const allowed =
    nodeEnv === "production" ? rawAllowed.filter((entry) => entry !== "*") : rawAllowed;
  if (allowed.length === 0) return;

  const allowAll = allowed.includes("*");
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && (allowAll || allowed.includes(origin))) {
      res.setHeader("Access-Control-Allow-Origin", allowAll ? "*" : origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, X-Request-Id",
      );
      res.setHeader("Access-Control-Max-Age", "86400");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
}

/**
 * Serve the built Vela Web PWA (`apps/web/dist`) on the same Express origin.
 * Returns true if the dist directory exists and was mounted.
 */
export function mountWebApp(app: Express, distDir: string): boolean {
  const indexHtml = path.join(distDir, "index.html");
  if (!fs.existsSync(indexHtml)) {
    return false;
  }

  app.use(
    express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        res.setHeader("Content-Security-Policy", PWA_CONTENT_SECURITY_POLICY);
        const normalized = filePath.replace(/\\/g, "/");
        if (normalized.includes("/assets/")) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else if (
          normalized.endsWith("/sw.js") ||
          normalized.endsWith("/index.html") ||
          normalized.endsWith("/manifest.webmanifest")
        ) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    }),
  );

  app.get("*", (req: Request, res: Response, next: NextFunction) => {
    if (isApiPath(req.path)) {
      next();
      return;
    }
    res.setHeader("Content-Security-Policy", PWA_CONTENT_SECURITY_POLICY);
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(indexHtml);
  });

  return true;
}
