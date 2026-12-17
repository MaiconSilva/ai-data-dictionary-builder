import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { HttpError } from "../../http-error.js";
import type { SourceConnectionConfig } from "../database/connection.service.js";
import {
  decryptCredentials,
  encryptCredentials,
} from "../database/encryption.service.js";
import { getDictPool } from "../database/pools.js";

export type DatabaseConfigView = {
  id: number;
  name: string;
  host: string | null;
  port: number;
  schemaName: string | null;
  username: string | null;
  hasPassword: boolean;
  imported: boolean;
  connectionLocked: boolean;
};

type DatabaseRow = RowDataPacket & {
  id: number;
  name: string;
  host: string | null;
  port: number;
  schema_name: string | null;
  credentials_encrypted: string | null;
  table_count: number;
};

type ConnectionInput = {
  host: string;
  port: number;
  schemaName: string;
  username: string;
};

type CreateInput = ConnectionInput & {
  name: string;
  password: string;
};

type UpdateInput = ConnectionInput & {
  name: string;
  password?: string;
};

const NAME_MAX = 255;
const HOST_MAX = 255;
const SCHEMA_MAX = 255;
const USERNAME_MAX = 255;
const PASSWORD_MAX = 256;

export async function getDatabaseConfig(
  databaseId: number,
): Promise<DatabaseConfigView | null> {
  const row = await loadRow(getDictPool(), databaseId);
  if (!row) {
    return null;
  }
  return toView(row);
}

export async function createDatabase(
  body: unknown,
): Promise<DatabaseConfigView> {
  const input = parseCreateBody(body);
  const encrypted = encryptCredentials({
    username: input.username,
    password: input.password,
  });
  let databaseId: number;
  try {
    const [result] = await getDictPool().query<ResultSetHeader>(
      `INSERT INTO \`databases\`
         (name, host, port, schema_name, credentials_encrypted)
       VALUES (?, ?, ?, ?, ?)`,
      [input.name, input.host, input.port, input.schemaName, encrypted],
    );
    databaseId = result.insertId;
  } catch (error) {
    throw duplicateName(error);
  }

  const created = await getDatabaseConfig(databaseId);
  if (!created) {
    throw new Error("Database was created but could not be read");
  }
  return created;
}

export async function updateDatabase(
  databaseId: number,
  body: unknown,
): Promise<DatabaseConfigView | null> {
  const input = parseUpdateBody(body);
  const pool = getDictPool();
  const existing = await loadRow(pool, databaseId);
  if (!existing) {
    return null;
  }

  if (isConnectionLocked(existing)) {
    const unchanged =
      (existing.host ?? "") === input.host &&
      Number(existing.port) === input.port &&
      (existing.schema_name ?? "") === input.schemaName;
    if (!unchanged) {
      throw new HttpError(
        409,
        "Host, port, and database name cannot be changed after the schema has been imported",
      );
    }
  }

  const encrypted = nextCredentials(existing, input);
  try {
    await pool.query(
      `UPDATE \`databases\`
       SET name = ?, host = ?, port = ?, schema_name = ?, credentials_encrypted = ?
       WHERE id = ?`,
      [
        input.name,
        input.host,
        input.port,
        input.schemaName,
        encrypted,
        databaseId,
      ],
    );
  } catch (error) {
    throw duplicateName(error);
  }

  return getDatabaseConfig(databaseId);
}

export async function deleteDatabase(databaseId: number): Promise<boolean> {
  const [result] = await getDictPool().query<ResultSetHeader>(
    "DELETE FROM `databases` WHERE id = ?",
    [databaseId],
  );
  return result.affectedRows > 0;
}

export async function requireSourceConnection(
  databaseId: number,
): Promise<SourceConnectionConfig> {
  const row = await loadRow(getDictPool(), databaseId);
  if (!row) {
    throw new HttpError(404, "Database not found");
  }
  if (!row.host || !row.schema_name || !row.credentials_encrypted) {
    throw new HttpError(400, "Connection settings are incomplete");
  }
  const credentials = decryptCredentials(row.credentials_encrypted);
  return {
    host: row.host,
    port: Number(row.port),
    database: row.schema_name,
    user: credentials.username,
    password: credentials.password,
  };
}

export function parseConnectionTestBody(body: unknown): SourceConnectionConfig {
  const record = asRecord(body);
  const connection = parseConnection(record);
  const password = parsePassword(record.password);
  return {
    host: connection.host,
    port: connection.port,
    database: connection.schemaName,
    user: connection.username,
    password,
  };
}

async function loadRow(
  pool: Pool,
  databaseId: number,
): Promise<DatabaseRow | null> {
  const [rows] = await pool.query<DatabaseRow[]>(
    `SELECT
       d.id,
       d.name,
       d.host,
       d.port,
       d.schema_name,
       d.credentials_encrypted,
       (SELECT COUNT(*) FROM \`tables\` t WHERE t.database_id = d.id) AS table_count
     FROM \`databases\` d
     WHERE d.id = ?
     LIMIT 1`,
    [databaseId],
  );
  return rows[0] ?? null;
}

function toView(row: DatabaseRow): DatabaseConfigView {
  const imported = Number(row.table_count) > 0;
  let username: string | null = null;
  if (row.credentials_encrypted) {
    username = decryptCredentials(row.credentials_encrypted).username;
  }
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: Number(row.port),
    schemaName: row.schema_name,
    username,
    hasPassword: row.credentials_encrypted !== null,
    imported,
    connectionLocked: isConnectionLocked(row),
  };
}

function isConnectionLocked(row: DatabaseRow): boolean {
  return (
    Number(row.table_count) > 0 &&
    Boolean(row.host) &&
    Boolean(row.schema_name)
  );
}

function nextCredentials(existing: DatabaseRow, input: UpdateInput): string {
  const passwordProvided = input.password !== undefined;
  if (!existing.credentials_encrypted) {
    if (!passwordProvided) {
      throw new HttpError(400, "Password is required");
    }
    return encryptCredentials({
      username: input.username,
      password: input.password ?? "",
    });
  }

  if (!passwordProvided) {
    const current = decryptCredentials(existing.credentials_encrypted);
    if (current.username === input.username) {
      return existing.credentials_encrypted;
    }
    return encryptCredentials({
      username: input.username,
      password: current.password,
    });
  }

  return encryptCredentials({
    username: input.username,
    password: input.password ?? "",
  });
}

function parseCreateBody(body: unknown): CreateInput {
  const record = asRecord(body);
  return {
    name: parseName(record.name),
    ...parseConnection(record),
    password: parsePassword(record.password),
  };
}

function parseUpdateBody(body: unknown): UpdateInput {
  const record = asRecord(body);
  const password = Object.prototype.hasOwnProperty.call(record, "password")
    ? parsePassword(record.password)
    : undefined;
  return {
    name: parseName(record.name),
    ...parseConnection(record),
    password,
  };
}

function parseConnection(record: Record<string, unknown>): ConnectionInput {
  return {
    host: parseHost(record.host),
    port: parsePort(record.port),
    schemaName: requireText(record.schemaName, "Database name", SCHEMA_MAX),
    username: parseUsername(record.username),
  };
}

function parseName(value: unknown): string {
  return requireText(value, "Display name", NAME_MAX);
}

function parseHost(value: unknown): string {
  const host = requireText(value, "Host", HOST_MAX);
  if (/[\s@/\\]/.test(host) || host.includes("://")) {
    throw new HttpError(400, "Host is invalid");
  }
  return host;
}

function parseUsername(value: unknown): string {
  const username = requireText(value, "Username", USERNAME_MAX);
  if (/\s/.test(username)) {
    throw new HttpError(400, "Username is invalid");
  }
  return username;
}

function parsePassword(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "Password is required");
  }
  if (value.length > PASSWORD_MAX) {
    throw new HttpError(400, "Password is too long");
  }
  if (value.includes("\0")) {
    throw new HttpError(400, "Password contains invalid characters");
  }
  return value;
}

function parsePort(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    return 3306;
  }
  const port =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(400, "Port must be an integer between 1 and 65535");
  }
  return port;
}

function requireText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string") {
    throw new HttpError(400, `${label} is required`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new HttpError(400, `${label} is required`);
  }
  if (trimmed.length > max) {
    throw new HttpError(400, `${label} is too long`);
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new HttpError(400, `${label} contains invalid characters`);
  }
  return trimmed;
}

function asRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function duplicateName(error: unknown): unknown {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "ER_DUP_ENTRY"
  ) {
    return new HttpError(
      409,
      "A database with this display name already exists",
    );
  }
  return error;
}
