import type { FastifyInstance } from "fastify";
import { beginColumnDescriptionGeneration } from "./column-description.service.js";
import { generateCommonColumnDescriptions } from "./common-column-description.service.js";
import {
  beginDescriptionGeneration,
  releaseDatabaseGeneration,
  reserveDatabaseGeneration,
} from "./dictionary-agent.service.js";
import { beginDictionaryBuild } from "./dictionary-build.service.js";
import { beginDictionaryGeneration } from "./dictionary-generation.service.js";
import { beginDescriptionRefinement } from "./semantic-refinement.service.js";

export async function registerDictionaryAgentRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post<{ Params: { id: string } }>(
    "/databases/:id/generate-descriptions",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await beginDescriptionGeneration(databaseId);
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      if (result.status === "already_running") {
        return reply.code(409).send({
          error: "Description generation is already running for this database",
        });
      }
      if (result.status === "completed") {
        return reply.send({
          databaseId: result.databaseId,
          status: "completed",
          pending: 0,
        });
      }

      return reply.code(202).send({
        databaseId: result.databaseId,
        status: "started",
        pending: result.pending,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/generate-common-column-descriptions",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      if (!reserveDatabaseGeneration(databaseId)) {
        return reply.code(409).send({
          error: "Description generation is already running for this database",
        });
      }

      try {
        const result = await generateCommonColumnDescriptions(databaseId);
        if (result.status === "not_found") {
          return reply.code(404).send({ error: "Database not found" });
        }

        return reply.send({
          databaseId: result.databaseId,
          analyzed: result.analyzed,
          updated: result.updated,
          skipped: result.skipped,
        });
      } finally {
        releaseDatabaseGeneration(databaseId);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/generate-column-descriptions",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await beginColumnDescriptionGeneration(databaseId);
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      if (result.status === "already_running") {
        return reply.code(409).send({
          error: "Description generation is already running for this database",
        });
      }
      if (result.status === "completed") {
        return reply.send({
          databaseId: result.databaseId,
          status: "completed",
          pending: 0,
        });
      }

      return reply.code(202).send({
        databaseId: result.databaseId,
        status: "started",
        pending: result.pending,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/generate",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await beginDictionaryGeneration(databaseId);
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      if (result.status === "already_running") {
        return reply.code(409).send({
          error: "Description generation is already running for this database",
        });
      }
      if (result.status === "completed") {
        return reply.send({
          databaseId: result.databaseId,
          status: "completed",
          pendingTables: 0,
          pendingColumns: 0,
        });
      }

      return reply.code(202).send({
        databaseId: result.databaseId,
        status: "started",
        pendingTables: result.pendingTables,
        pendingColumns: result.pendingColumns,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/build",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await beginDictionaryBuild(databaseId);
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      if (result.status === "already_running") {
        return reply.code(409).send({
          error: "Description generation is already running for this database",
        });
      }

      return reply.code(202).send({
        databaseId: result.databaseId,
        status: "started",
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/refine-descriptions",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await beginDescriptionRefinement(databaseId);
      if (result.status === "not_found") {
        return reply.code(404).send({ error: "Database not found" });
      }
      if (result.status === "already_running") {
        return reply.code(409).send({
          error: "Description generation is already running for this database",
        });
      }
      if (result.status === "completed") {
        return reply.send({
          databaseId: result.databaseId,
          status: "completed",
          tables: result.tables,
          columns: result.columns,
        });
      }

      return reply.code(202).send({
        databaseId: result.databaseId,
        status: "started",
        tables: result.tables,
        columns: result.columns,
      });
    },
  );
}
