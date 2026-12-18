import type {
  ChatHistoryTurn,
  ChatResponse,
  DatabaseConfig,
  DatabaseSummary,
  SchemaImportResult,
  TableDetail,
  TableSummary,
} from "../types/index.ts";

const API_URL = (
  import.meta.env.VITE_API_URL || "http://localhost:3000"
).replace(/\/$/, "");

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
};

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, signal } = options;
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      signal,
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new Error("Could not reach the API");
  }

  if (response.status === 204) {
    return undefined as T;
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) {
        message = payload.error;
      }
    } catch {
      // Non-JSON error bodies fall back to the status message.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export type ConnectionInput = {
  host: string;
  port: number;
  schemaName: string;
  username: string;
  password: string;
};

export type DatabaseWriteInput = {
  name: string;
  host: string;
  port: number;
  schemaName: string;
  username: string;
  password?: string;
};

export function listDatabases(signal?: AbortSignal) {
  return request<{ databases: DatabaseSummary[] }>("/databases", { signal });
}

export function getDatabase(databaseId: number, signal?: AbortSignal) {
  return request<{ database: DatabaseConfig }>(`/databases/${databaseId}`, {
    signal,
  });
}

export function createDatabase(body: DatabaseWriteInput, signal?: AbortSignal) {
  return request<{ database: DatabaseConfig }>("/databases", {
    method: "POST",
    body,
    signal,
  });
}

export function updateDatabase(
  databaseId: number,
  body: DatabaseWriteInput,
  signal?: AbortSignal,
) {
  return request<{ database: DatabaseConfig }>(`/databases/${databaseId}`, {
    method: "PATCH",
    body,
    signal,
  });
}

export function deleteDatabase(databaseId: number, signal?: AbortSignal) {
  return request<void>(`/databases/${databaseId}`, {
    method: "DELETE",
    signal,
  });
}

export function testConnection(body: ConnectionInput, signal?: AbortSignal) {
  return request<{ ok: true }>("/databases/test-connection", {
    method: "POST",
    body,
    signal,
  });
}

export function testSavedConnection(databaseId: number, signal?: AbortSignal) {
  return request<{ ok: true }>(`/databases/${databaseId}/test-connection`, {
    method: "POST",
    signal,
  });
}

export function importDatabase(databaseId: number, signal?: AbortSignal) {
  return request<SchemaImportResult>(`/databases/${databaseId}/import`, {
    method: "POST",
    signal,
  });
}

export function buildDictionary(databaseId: number, signal?: AbortSignal) {
  return request<{ databaseId: number; status: "started" }>(
    `/databases/${databaseId}/build`,
    { method: "POST", signal },
  );
}

export function listTables(databaseId: number, signal?: AbortSignal) {
  return request<{ databaseId: number; tables: TableSummary[] }>(
    `/databases/${databaseId}/tables`,
    { signal },
  );
}

export function getTable(tableId: number, signal?: AbortSignal) {
  return request<{ table: TableDetail }>(`/tables/${tableId}`, { signal });
}

export function sendChat(
  databaseId: number,
  body: { message: string; history: ChatHistoryTurn[] },
  signal?: AbortSignal,
) {
  return request<ChatResponse>(`/databases/${databaseId}/chat`, {
    method: "POST",
    body,
    signal,
  });
}
