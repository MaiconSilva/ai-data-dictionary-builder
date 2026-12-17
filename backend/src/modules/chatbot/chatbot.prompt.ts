import type { ChatMessage } from "../ai/ai.types.js";
import type { ChatTurn, ModelChatResponse } from "./chatbot.types.js";

const RULES = `You are a database assistant with knowledge of the
database schema and its business data dictionary.

Answer user questions using the provided context.

Rules:
- Use only documented tables and columns.
- Never invent database structures or business rules.
- Generate MySQL-compatible SELECT queries when
  the user requests information from database records.
- If information is insufficient, ask for clarification.
- Never claim that a query was executed.
- Explain what generated queries retrieve.
- Answer in the user's language.`;

const RESPONSE_CONTRACT = `You cannot connect to the database or execute SQL.
Use earlier turns to resolve follow-up questions.

Return only a JSON object with this shape:
{
  "type": "message" | "query" | "clarification",
  "message": "answer in the user's language",
  "sql": "one MySQL SELECT statement, or null",
  "tables": ["documented table names used in the answer"]
}

Use "query" when answering with a SELECT.
Use "message" for a business or technical answer that does not need a query.
Use "clarification" when the question is ambiguous or the context is insufficient.
sql must be null unless type is "query".`;

const MESSAGE_LIMIT = 8_000;

export function buildChatMessages(input: {
  databaseName: string;
  context: string;
  history: ChatTurn[];
  message: string;
}): ChatMessage[] {
  const context =
    input.context.trim() === ""
      ? "No documented tables were retrieved for this question."
      : input.context.trim();
  const system = [
    RULES,
    "",
    RESPONSE_CONTRACT,
    "",
    `Database: ${input.databaseName}`,
    "",
    "Database context:",
    context,
  ].join("\n");

  const history: ChatMessage[] = input.history.slice(-10).map((turn) => ({
    role: turn.role,
    content: turn.content.length > 4_000 ? turn.content.slice(0, 4_000) : turn.content,
  }));

  return [
    { role: "system", content: system },
    ...history,
    { role: "user", content: input.message },
  ];
}

export function parseChatCompletion(raw: string): ModelChatResponse {
  const payload = parseJsonObject(raw);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("DeepSeek returned an invalid response");
  }

  const record = payload as {
    type?: unknown;
    message?: unknown;
    sql?: unknown;
    tables?: unknown;
  };
  if (
    record.type !== "message" &&
    record.type !== "query" &&
    record.type !== "clarification"
  ) {
    throw new Error("DeepSeek returned an unknown response type");
  }
  if (typeof record.message !== "string" || record.message.trim() === "") {
    throw new Error("DeepSeek returned an empty message");
  }
  if (record.message.trim().length > MESSAGE_LIMIT) {
    throw new Error("DeepSeek message exceeds the length limit");
  }

  const sql = readSql(record.sql);
  if (record.type === "query" && (sql === null || sql.trim() === "")) {
    throw new Error("DeepSeek query response did not include SQL");
  }

  return {
    type: record.type,
    message: record.message.trim(),
    sql: record.type === "query" ? sql : null,
    tables: readTables(record.tables),
  };
}

export function retryInstruction(reason: string): string {
  return `Your previous response was invalid: ${reason}. Return only the JSON object. Use type "clarification" when a single MySQL SELECT cannot be written from the documented tables and columns. Use AS for every output alias.`;
}

function parseJsonObject(raw: string): unknown {
  let text = raw.replace(/^\uFEFF/, "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) {
    text = fenced[1].trim();
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1)) as unknown;
      } catch {
        throw new Error("DeepSeek returned an invalid response");
      }
    }
    throw new Error("DeepSeek returned an invalid response");
  }
}

function readSql(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error("DeepSeek returned an invalid SQL value");
  }
  const sql = stripSqlFence(value.trim());
  if (sql.length > 20_000) {
    throw new Error("DeepSeek SQL exceeds the length limit");
  }
  return sql === "" ? null : sql;
}

function stripSqlFence(sql: string): string {
  const fenced = /^```(?:sql)?\s*([\s\S]*?)\s*```$/i.exec(sql);
  return fenced ? fenced[1].trim() : sql;
}

function readTables(value: unknown): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("DeepSeek returned an invalid table list");
  }
  const tables: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error("DeepSeek returned an invalid table list");
    }
    tables.push(item.trim());
  }
  return tables;
}
