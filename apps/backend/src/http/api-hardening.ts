import type { Express, NextFunction, Request, Response } from "express";

/**
 * One trusted hop (Railway's proxy). A numeric hop count is not `true`, so
 * express-rate-limit does not treat it as a permissive trust-proxy setting,
 * and `req.ip` is the client address in `X-Forwarded-For` rather than the socket.
 * The hop count is not a trust subnet. `proxy-addr` is still pinned to 2.0.8
 * or newer so a short IPv4-mapped IPv6 subnet cannot be trusted as every address.
 */
export const HSTS_HEADER_VALUE = "max-age=31536000";
export const DEFAULT_API_CSP = "default-src 'none'; frame-ancestors 'none'";

export function applyApiHardening(
  app: Express,
  nodeEnv: string | undefined = process.env["NODE_ENV"],
): void {
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", DEFAULT_API_CSP);
    if (nodeEnv === "production") {
      res.setHeader("Strict-Transport-Security", HSTS_HEADER_VALUE);
    }
    next();
  });
}
