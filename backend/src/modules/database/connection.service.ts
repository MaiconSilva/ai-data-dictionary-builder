import mysql, { type Connection, type ConnectionOptions } from "mysql2/promise";
import { HttpError } from "../../http-error.js";

export type SourceConnectionConfig = {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
};

const CONNECTION_MESSAGES: Record<string, string> = {
  ER_ACCESS_DENIED_ERROR: "Access denied for the provided username and password",
  ER_ACCESS_DENIED_NO_PASSWORD_ERROR:
    "Access denied for the provided username and password",
  ER_DBACCESS_DENIED_ERROR: "Access denied for this database",
  ER_BAD_DB_ERROR: "Database not found on the server",
  ER_HOST_NOT_PRIVILEGED: "This host is not allowed to connect",
  ER_HOST_IS_BLOCKED: "This host is blocked by the database server",
  ENOTFOUND: "Database host could not be resolved",
  EAI_AGAIN: "Database host could not be resolved",
  ECONNREFUSED: "Connection refused by the database host",
  EHOSTUNREACH: "Database host could not be reached",
  ENETUNREACH: "Database host could not be reached",
  ETIMEDOUT: "Connection to the database timed out",
  ECONNRESET: "Connection to the database was reset",
  PROTOCOL_CONNECTION_LOST: "The database connection was lost",
  HANDSHAKE_SSL_ERROR: "TLS handshake with the database failed",
  HANDSHAKE_NO_SSL_ERROR: "The database server did not accept a TLS connection",
  DEPTH_ZERO_SELF_SIGNED_CERT: "The database TLS certificate is not trusted",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE:
    "The database TLS certificate could not be verified",
  ERR_TLS_CERT_ALTNAME_INVALID:
    "The database TLS certificate does not match the host",
  CERT_HAS_EXPIRED: "The database TLS certificate has expired",
};

export function connectionFailureCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function safeConnectionError(error: unknown): string {
  const code = connectionFailureCode(error) ?? "";
  const known = CONNECTION_MESSAGES[code];
  if (known) {
    return known;
  }
  if (/SSL|TLS|CERT/i.test(code)) {
    return "The database TLS certificate could not be verified";
  }
  return "Could not connect to the database";
}

function isLoopback(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/\.$/, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function sslForHost(host: string): ConnectionOptions["ssl"] {
  if (isLoopback(host)) {
    return undefined;
  }
  const normalized = host.trim().toLowerCase().replace(/\.$/, "");
  if (
    normalized.endsWith(".rds.amazonaws.com") ||
    normalized.endsWith(".rds.amazonaws.com.cn")
  ) {
    return "Amazon RDS";
  }
  return { rejectUnauthorized: true };
}

function mysqlOptions(config: SourceConnectionConfig): ConnectionOptions {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    connectTimeout: 15_000,
    multipleStatements: false,
    ssl: sslForHost(config.host),
  };
}

export async function withSourceConnection<T>(
  config: SourceConnectionConfig,
  fn: (connection: Connection) => Promise<T>,
): Promise<T> {
  const connection = await mysql.createConnection(mysqlOptions(config));
  try {
    await connection.query("SET SESSION transaction_read_only = 1");
    return await fn(connection);
  } finally {
    await connection.end().catch(() => undefined);
  }
}

export async function runSourceConnection<T>(
  config: SourceConnectionConfig,
  fn: (connection: Connection) => Promise<T>,
  onFailure?: (code: string | undefined) => void,
): Promise<T> {
  try {
    return await withSourceConnection(config, fn);
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }
    onFailure?.(connectionFailureCode(error));
    throw new HttpError(400, safeConnectionError(error));
  }
}

export async function testSourceConnection(
  config: SourceConnectionConfig,
  onFailure?: (code: string | undefined) => void,
): Promise<void> {
  await runSourceConnection(
    config,
    async (connection) => {
      await connection.query("SELECT 1");
    },
    onFailure,
  );
}
