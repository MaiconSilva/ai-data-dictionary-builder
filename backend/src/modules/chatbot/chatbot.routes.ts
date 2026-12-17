import type { FastifyInstance } from "fastify";
import { HttpError } from "../../http-error.js";
import { answerDatabaseQuestion } from "./chatbot.service.js";
import type { ChatRequest, ChatTurn } from "./chatbot.types.js";

const MESSAGE_LIMIT = 4_000;
const HISTORY_LIMIT = 20;
const HISTORY_CONTENT_LIMIT = 8_000;

export async function registerChatbotRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { id: string }; Body: unknown }>(
    "/databases/:id/chat",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await answerDatabaseQuestion(databaseId, readChatRequest(request.body));
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      return reply.send(result.response);
    },
  );
}

export function readChatRequest(body: unknown): ChatRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Invalid chat request");
  }

  const record = body as { message?: unknown; history?: unknown };
  if (typeof record.message !== "string" || record.message.trim() === "") {
    throw new HttpError(400, "Message is required");
  }
  const message = record.message.trim();
  if (message.length > MESSAGE_LIMIT) {
    throw new HttpError(400, "Message is too long");
  }

  return {
    message,
    history: readHistory(record.history),
  };
}

function readHistory(value: unknown): ChatTurn[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new HttpError(400, "Invalid chat history");
  }
  if (value.length > HISTORY_LIMIT) {
    throw new HttpError(400, "Chat history is too long");
  }

  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new HttpError(400, "Invalid chat history");
    }
    const turn = item as { role?: unknown; content?: unknown };
    if (turn.role !== "user" && turn.role !== "assistant") {
      throw new HttpError(400, "Invalid chat history");
    }
    if (typeof turn.content !== "string" || turn.content.trim() === "") {
      throw new HttpError(400, "Invalid chat history");
    }
    if (turn.content.length > HISTORY_CONTENT_LIMIT) {
      throw new HttpError(400, "Chat history is too long");
    }
    return { role: turn.role, content: turn.content.trim() };
  });
}
