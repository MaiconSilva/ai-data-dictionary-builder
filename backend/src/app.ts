import cors from "@fastify/cors";
import Fastify from "fastify";
import { HttpError } from "./http-error.js";
import { registerChatbotRoutes } from "./modules/chatbot/chatbot.routes.js";
import { registerDataDictionaryRoutes } from "./modules/data-dictionary/routes.js";
import { registerDictionaryAgentRoutes } from "./modules/dictionary-agent/dictionary-agent.routes.js";
import { registerEmbeddingRoutes } from "./modules/embeddings/embedding.routes.js";

function allowedOrigins(): string[] {
  const configured =
    process.env.CORS_ORIGIN ??
    "http://localhost:5173,http://127.0.0.1:5173";
  return configured
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export async function buildApp() {
  const app = Fastify({
    logger: {
      redact: ["req.body.password", "password", "credentials_encrypted"],
    },
  });

  await app.register(cors, {
    origin: allowedOrigins(),
    methods: ["GET", "HEAD", "POST", "PATCH", "DELETE"],
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    app.log.error(error);
    const message =
      error instanceof Error ? error.message : "Internal server error";
    reply.code(500).send({ error: message });
  });

  await registerDataDictionaryRoutes(app);
  await registerDictionaryAgentRoutes(app);
  await registerEmbeddingRoutes(app);
  await registerChatbotRoutes(app);

  return app;
}