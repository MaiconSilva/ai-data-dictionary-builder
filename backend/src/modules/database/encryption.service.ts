import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const VERSION = 1;

export type StoredCredentials = {
  username: string;
  password: string;
};

function encryptionKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error("Missing required environment variable: ENCRYPTION_KEY");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  }
  return key;
}

export function assertEncryptionKey(): void {
  encryptionKey();
}

export function encryptCredentials(credentials: StoredCredentials): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(credentials), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([VERSION]), iv, tag, ciphertext]).toString(
    "base64",
  );
}

export function decryptCredentials(payload: string): StoredCredentials {
  const key = encryptionKey();
  try {
    const buffer = Buffer.from(payload, "base64");
    if (
      buffer.length < 1 + IV_LENGTH + TAG_LENGTH ||
      buffer[0] !== VERSION
    ) {
      throw new Error("Stored credentials could not be read");
    }
    const iv = buffer.subarray(1, 1 + IV_LENGTH);
    const tag = buffer.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
    const ciphertext = buffer.subarray(1 + IV_LENGTH + TAG_LENGTH);
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    return parseCredentials(plaintext);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Stored credentials could not be read"
    ) {
      throw error;
    }
    throw new Error("Stored credentials could not be read");
  }
}

function parseCredentials(plaintext: string): StoredCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new Error("Stored credentials could not be read");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Stored credentials could not be read");
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.username !== "string" || typeof record.password !== "string") {
    throw new Error("Stored credentials could not be read");
  }
  return { username: record.username, password: record.password };
}
