import type { FastifyInstance } from "fastify";
import { beginEmbeddingGeneration } from "./embedding.service.js";

export async function registerEmbeddingRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Params: { id: string } }>(
    "/databases/:id/generate-embeddings",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await beginEmbeddingGeneration(databaseId);
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      if (result.status === "already_running") {
        return reply.code(409).send({
          error: "Generation is already running for this database",
        });
      }
      if (result.status === "completed") {
        return reply.send({
          databaseId: result.summary.databaseId,
          status: "completed",
          analyzed: result.summary.analyzed,
          generated: result.summary.generated,
          skipped: result.summary.skipped,
          failed: result.summary.failed,
        });
      }

      return reply.code(202).send({
        databaseId: result.databaseId,
        status: "started",
        tables: result.tables,
      });
    },
  );
}
