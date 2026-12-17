import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { HttpError } from "../../http-error.js";
import {
  runSourceConnection,
  type SourceConnectionConfig,
} from "../database/connection.service.js";
import { getDictPool, withDictTransaction } from "../database/index.js";
import {
  currentSchemaName,
  discoverSchema,
  type DiscoveredSchema,
} from "../schema-discovery/index.js";
import { requireSourceConnection } from "./database-admin.js";
import type { StoredTableRelation } from "./table-relations.js";

export type ImportResult = {
  databaseId: number;
  created: boolean;
  tableCount: number;
  relationCount: number;
};

type IdRow = RowDataPacket & {
  id: number;
  schema_name: string | null;
};

type CountRow = RowDataPacket & { c: number };

export async function importDatabase(
  databaseId: number,
  onConnectionFailure?: (code: string | undefined) => void,
): Promise<ImportResult> {
  const config = await requireSourceConnection(databaseId);
  const existing = await readImportCounts(databaseId);
  if (!existing) {
    throw new HttpError(404, "Database not found");
  }

  if (existing.tableCount > 0) {
    await assertConfiguredSchema(config, onConnectionFailure);
    return {
      databaseId,
      created: false,
      tableCount: existing.tableCount,
      relationCount: existing.relationCount,
    };
  }

  const schema = await runSourceConnection(
    config,
    async (connection) => discoverSchema(connection),
    onConnectionFailure,
  );
  assertSchemaMatch(schema.schemaName, config.database);

  return withDictTransaction(async (conn) => {
    const locked = await lockDatabase(conn, databaseId);
    if (!locked) {
      throw new HttpError(404, "Database not found");
    }
    if (!sameSchema(locked.schema_name ?? "", schema.schemaName)) {
      throw new HttpError(
        409,
        "Database configuration changed during import. Try again.",
      );
    }

    const tableCount = await countTables(conn, databaseId);
    if (tableCount > 0) {
      return {
        databaseId,
        created: false,
        tableCount,
        relationCount: await countRelations(conn, databaseId),
      };
    }

    const tableIdByName = await insertTables(conn, databaseId, schema);
    const relationCount = await saveRelations(conn, tableIdByName, schema);
    return {
      databaseId,
      created: true,
      tableCount: schema.tables.length,
      relationCount,
    };
  });
}

async function assertConfiguredSchema(
  config: SourceConnectionConfig,
  onConnectionFailure?: (code: string | undefined) => void,
): Promise<void> {
  const current = await runSourceConnection(
    config,
    (connection) => currentSchemaName(connection),
    onConnectionFailure,
  );
  assertSchemaMatch(current, config.database);
}

function assertSchemaMatch(current: string, configured: string): void {
  if (!sameSchema(current, configured)) {
    throw new HttpError(
      400,
      "The connected database does not match the configured database name",
    );
  }
}

function sameSchema(left: string, right: string): boolean {
  return left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0;
}

async function readImportCounts(
  databaseId: number,
): Promise<{ tableCount: number; relationCount: number } | null> {
  const pool = getDictPool();
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  if (!rows[0]) {
    return null;
  }
  return {
    tableCount: await countTables(pool, databaseId),
    relationCount: await countRelations(pool, databaseId),
  };
}

async function lockDatabase(
  conn: PoolConnection,
  databaseId: number,
): Promise<IdRow | null> {
  const [rows] = await conn.query<IdRow[]>(
    "SELECT id, schema_name FROM `databases` WHERE id = ? FOR UPDATE",
    [databaseId],
  );
  return rows[0] ?? null;
}

async function countTables(
  conn: PoolConnection | ReturnType<typeof getDictPool>,
  databaseId: number,
): Promise<number> {
  const [rows] = await conn.query<CountRow[]>(
    "SELECT COUNT(*) AS c FROM `tables` WHERE database_id = ?",
    [databaseId],
  );
  return Number(rows[0]?.c ?? 0);
}

async function countRelations(
  conn: PoolConnection | ReturnType<typeof getDictPool>,
  databaseId: number,
): Promise<number> {
  const [rows] = await conn.query<CountRow[]>(
    `SELECT COALESCE(SUM(JSON_LENGTH(table_relations)), 0) AS c
     FROM \`tables\`
     WHERE database_id = ?`,
    [databaseId],
  );
  return Number(rows[0]?.c ?? 0);
}

async function insertTables(
  conn: PoolConnection,
  databaseId: number,
  schema: DiscoveredSchema,
): Promise<Map<string, number>> {
  const tableIdByName = new Map<string, number>();

  for (const table of schema.tables) {
    const [result] = await conn.query<ResultSetHeader>(
      `INSERT INTO \`tables\` (database_id, name, ddl, description, status, version)
       VALUES (?, ?, ?, NULL, 'pending', 0)`,
      [databaseId, table.name, table.ddl],
    );
    const tableId = result.insertId;
    tableIdByName.set(table.name, tableId);

    for (const column of table.columns) {
      await conn.query(
        `INSERT INTO table_columns
           (table_id, name, ordinal_position, description, status, version)
         VALUES (?, ?, ?, NULL, 'pending', 0)`,
        [tableId, column.name, column.ordinalPosition],
      );
    }
  }

  return tableIdByName;
}

async function saveRelations(
  conn: PoolConnection,
  tableIdByName: Map<string, number>,
  schema: DiscoveredSchema,
): Promise<number> {
  const byTable = new Map<string, StoredTableRelation[]>();

  for (const rel of schema.relations) {
    const fromId = tableIdByName.get(rel.fromTable);
    const toId = tableIdByName.get(rel.toTable);
    if (fromId === undefined || toId === undefined) {
      continue;
    }

    const list = byTable.get(rel.fromTable) ?? [];
    list.push({
      table_id: toId,
      direction: rel.direction,
      constraint_name: rel.constraintName,
      column_name: rel.fromColumn,
      related_column_name: rel.toColumn,
    });
    byTable.set(rel.fromTable, list);
  }

  let count = 0;
  for (const [tableName, relations] of byTable) {
    const tableId = tableIdByName.get(tableName);
    if (tableId === undefined) {
      continue;
    }
    await conn.query(
      "UPDATE `tables` SET table_relations = CAST(? AS JSON) WHERE id = ?",
      [JSON.stringify(relations), tableId],
    );
    count += relations.length;
  }

  return count;
}
