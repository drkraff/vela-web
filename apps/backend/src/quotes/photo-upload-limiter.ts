import { rateLimit, type RateLimitRequestHandler } from "express-rate-limit";
import { sendRateLimitKey, type SendLimiterOverrides } from "./send-limiter.js";

export const PHOTO_UPLOAD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export const PHOTO_UPLOAD_RATE_LIMIT_MAX = 60;

export const PHOTO_UPLOAD_RATE_LIMIT_MESSAGE = {
  error: "Too many photo uploads, please try again later",
} as const;

export function createPhotoUploadLimiter(
  overrides: SendLimiterOverrides = {},
): RateLimitRequestHandler {
  return rateLimit({
    windowMs: PHOTO_UPLOAD_RATE_LIMIT_WINDOW_MS,
    max: PHOTO_UPLOAD_RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: PHOTO_UPLOAD_RATE_LIMIT_MESSAGE,
    keyGenerator: (req) => sendRateLimitKey(req.contractor?.contractorId),
    validate: { keyGeneratorIpFallback: false },
    ...overrides,
  });
}
