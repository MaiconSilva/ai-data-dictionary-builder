import type { FastifyInstance } from "fastify";
import { testSourceConnection } from "../database/connection.service.js";
import { getDictPool } from "../database/pools.js";
import {
  createDatabase,
  deleteDatabase,
  getDatabaseConfig,
  parseConnectionTestBody,
  requireSourceConnection,
  updateDatabase,
} from "./database-admin.js";
import { importDatabase } from "./import.js";
import {
  getTableDetail,
  listDatabases,
  listTablesForDatabase,
} from "./queries.js";

function parseDatabaseId(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) {
    return null;
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    return null;
  }
  return id;
}

function connectionFailureLogger(request: {
  log: { warn: (object: Record<string, unknown>, message: string) => void };
}): (code: string | undefined) => void {
  return (code) => {
    request.log.warn({ code }, "Source connection failed");
  };
}

export async function registerDataDictionaryRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post("/databases/test-connection", async (request, reply) => {
    const config = parseConnectionTestBody(request.body);
    await testSourceConnection(config, connectionFailureLogger(request));
    return reply.send({ ok: true });
  });

  app.post("/databases", async (request, reply) => {
    const database = await createDatabase(request.body);
    return reply.code(201).send({ database });
  });

  app.get("/databases", async (_request, reply) => {
    const databases = await listDatabases(getDictPool());
    return reply.send({ databases });
  });

  app.get<{ Params: { id: string } }>("/databases/:id", async (request, reply) => {
    const databaseId = parseDatabaseId(request.params.id);
    if (databaseId === null) {
      return reply.code(400).send({ error: "Invalid database id" });
    }

    const database = await getDatabaseConfig(databaseId);
    if (!database) {
      return reply.code(404).send({ error: "Database not found" });
    }
    return reply.send({ database });
  });

  app.patch<{ Params: { id: string } }>(
    "/databases/:id",
    async (request, reply) => {
      const databaseId = parseDatabaseId(request.params.id);
      if (databaseId === null) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const database = await updateDatabase(databaseId, request.body);
      if (!database) {
        return reply.code(404).send({ error: "Database not found" });
      }
      return reply.send({ database });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/databases/:id",
    async (request, reply) => {
      const databaseId = parseDatabaseId(request.params.id);
      if (databaseId === null) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const deleted = await deleteDatabase(databaseId);
      if (!deleted) {
        return reply.code(404).send({ error: "Database not found" });
      }
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/test-connection",
    async (request, reply) => {
      const databaseId = parseDatabaseId(request.params.id);
      if (databaseId === null) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const config = await requireSourceConnection(databaseId);
      await testSourceConnection(config, connectionFailureLogger(request));
      return reply.send({ ok: true });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/databases/:id/import",
    async (request, reply) => {
      const databaseId = parseDatabaseId(request.params.id);
      if (databaseId === null) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const result = await importDatabase(
        databaseId,
        connectionFailureLogger(request),
      );
      return reply.code(result.created ? 201 : 200).send(result);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/databases/:id/tables",
    async (request, reply) => {
      const databaseId = Number(request.params.id);
      if (!Number.isInteger(databaseId) || databaseId <= 0) {
        return reply.code(400).send({ error: "Invalid database id" });
      }

      const tables = await listTablesForDatabase(getDictPool(), databaseId);
      if (tables === null) {
        return reply.code(404).send({ error: "Database not found" });
      }

      return reply.send({ databaseId, tables });
    },
  );

  app.get<{ Params: { id: string } }>("/tables/:id", async (request, reply) => {
    const tableId = Number(request.params.id);
    if (!Number.isFinite(tableId) || tableId <= 0) {
      return reply.code(400).send({ error: "Invalid table id" });
    }

    const table = await getTableDetail(getDictPool(), tableId);
    if (!table) {
      return reply.code(404).send({ error: "Table not found" });
    }

    return reply.send({ table });
  });
}
