/** bcrypt hashes only the first 72 bytes. Longer secrets compare equal to that prefix. */
export const BCRYPT_MAX_BYTES = 72;
export const DISPLAY_NAME_MAX_LENGTH = 120;
export const DUMMY_BCRYPT_HASH = "$2b$12$MmECYchhx1hCTeg.vkk4du3bME/KUhxSU6taRYFjDw6UBNzPjMiVq";

export const PASSWORD_TOO_SHORT = "Password must be at least 8 characters";
export const PASSWORD_TOO_LONG = "Password must be at most 72 bytes";

export function passwordExceedsBcryptLimit(password: string): boolean {
  return Buffer.byteLength(password, "utf8") > BCRYPT_MAX_BYTES;
}

/** Register check. Missing and short passwords keep the existing message. */
export function passwordPolicyError(password: unknown): string | null {
  if (typeof password !== "string" || password.length < 8) {
    return PASSWORD_TOO_SHORT;
  }
  if (passwordExceedsBcryptLimit(password)) {
    return PASSWORD_TOO_LONG;
  }
  return null;
}

export type DisplayNameParseResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

export function parseRegisterDisplayName(value: unknown): DisplayNameParseResult {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "displayName must be a string" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
    return { ok: false, error: "displayName must be at most 120 characters" };
  }
  return { ok: true, value: trimmed };
}
