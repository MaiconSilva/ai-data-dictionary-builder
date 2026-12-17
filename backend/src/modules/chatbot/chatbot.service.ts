import { complete } from "../ai/ai.service.js";
import type { ChatMessage } from "../ai/ai.types.js";
import { retrieveDatabaseContext } from "../rag/retrieval.service.js";
import {
  buildChatMessages,
  parseChatCompletion,
  retryInstruction,
} from "./chatbot.prompt.js";
import type { ChatRequest, ChatResponse, ChatTurn, ModelChatResponse } from "./chatbot.types.js";
import { validateSelectSql, type SqlCatalogTable } from "./sql-guard.js";

const RETRIEVAL_CHAR_LIMIT = 2_000;

export async function answerDatabaseQuestion(
  databaseId: number,
  request: ChatRequest,
): Promise<{ status: "not_found" } | { status: "ok"; response: ChatResponse }> {
  const retrieved = await retrieveDatabaseContext(
    databaseId,
    retrievalText(request.message, request.history),
  );
  if (!retrieved) {
    return { status: "not_found" };
  }

  const messages = buildChatMessages({
    databaseName: retrieved.databaseName,
    context: retrieved.context,
    history: request.history,
    message: request.message,
  });
  const response = await completeWithRetry(messages, retrieved.catalog);
  return { status: "ok", response };
}

export function retrievalText(message: string, history: ChatTurn[]): string {
  const prior = history
    .filter((turn) => turn.role === "user")
    .map((turn) => turn.content.trim())
    .filter(Boolean)
    .slice(-3);
  const combined = [...prior, message.trim()].join("\n");
  if (combined.length <= RETRIEVAL_CHAR_LIMIT) {
    return combined;
  }
  return combined.slice(combined.length - RETRIEVAL_CHAR_LIMIT);
}

async function completeWithRetry(
  messages: ChatMessage[],
  catalog: SqlCatalogTable[],
): Promise<ChatResponse> {
  try {
    return finalize(await requestCompletion(messages), catalog);
  } catch (error) {
    if (!isInvalidAnswer(error)) {
      throw error;
    }
    const retried = await requestCompletion([
      ...messages,
      { role: "user", content: retryInstruction(error.message) },
    ]);
    try {
      return finalize(retried, catalog);
    } catch (second) {
      if (!isInvalidAnswer(second)) {
        throw second;
      }
      return {
        type: "clarification",
        message: retried.message,
        tables: canonicalTables(retried.tables, catalog),
      };
    }
  }
}

function isInvalidAnswer(error: unknown): error is Error {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.message.startsWith("DeepSeek returned") ||
    error.message.startsWith("DeepSeek query") ||
    error.message.startsWith("DeepSeek message") ||
    error.message.startsWith("DeepSeek SQL") ||
    error.message.startsWith("Unknown ") ||
    error.message.startsWith("Only a single") ||
    error.message.startsWith("Query does not") ||
    error.message.startsWith("SQL ")
  );
}

async function requestCompletion(messages: ChatMessage[]): Promise<ModelChatResponse> {
  return parseChatCompletion(await complete(messages, { json: true }));
}

function finalize(parsed: ModelChatResponse, catalog: SqlCatalogTable[]): ChatResponse {
  const listed = canonicalTables(parsed.tables, catalog);
  if (parsed.type !== "query" || parsed.sql === null) {
    return {
      type: parsed.type === "query" ? "clarification" : parsed.type,
      message: parsed.message,
      tables: listed,
    };
  }

  const referenced = validateSelectSql(parsed.sql, catalog);
  return {
    type: "query",
    message: parsed.message,
    sql: parsed.sql.trim(),
    tables: mergeTables(listed, referenced),
  };
}

function canonicalTables(names: string[], catalog: SqlCatalogTable[]): string[] {
  const byLower = new Map(catalog.map((table) => [table.name.toLowerCase(), table.name]));
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const canonical = byLower.get(name.trim().toLowerCase());
    if (!canonical || seen.has(canonical)) {
      continue;
    }
    seen.add(canonical);
    result.push(canonical);
  }
  return result;
}

function mergeTables(listed: string[], referenced: string[]): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const name of [...listed, ...referenced]) {
    const key = name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(name);
  }
  return merged;
}
