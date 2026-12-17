import type { Connection, RowDataPacket } from "mysql2/promise";
import type {
  DiscoveredRelation,
  DiscoveredSchema,
  DiscoveredTable,
} from "./types.js";

type TableRow = RowDataPacket & { TABLE_NAME: string };

type ShowCreateRow = RowDataPacket & {
  Table: string;
  "Create Table": string;
};

type ColumnRow = RowDataPacket & {
  COLUMN_NAME: string;
  ORDINAL_POSITION: number;
};

type FkRow = RowDataPacket & {
  CONSTRAINT_NAME: string;
  TABLE_NAME: string;
  COLUMN_NAME: string;
  REFERENCED_TABLE_NAME: string;
  REFERENCED_COLUMN_NAME: string;
};

export async function discoverSchema(
  pool: Connection,
): Promise<DiscoveredSchema> {
  const schemaName = await currentSchemaName(pool);
  const tableNames = await listBaseTables(pool, schemaName);
  const tables: DiscoveredTable[] = [];

  for (const name of tableNames) {
    const ddl = await fetchCreateTable(pool, name);
    const columns = await fetchColumns(pool, schemaName, name);
    tables.push({ name, ddl, columns });
  }

  const relations = await fetchForeignKeyRelations(pool, schemaName);

  return { schemaName, tables, relations };
}

export async function currentSchemaName(pool: Connection): Promise<string> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT DATABASE() AS db");
  const db = rows[0]?.db;
  if (typeof db !== "string" || db === "") {
    throw new Error("Source connection has no default database selected");
  }
  return db;
}

async function listBaseTables(
  pool: Connection,
  schemaName: string,
): Promise<string[]> {
  const [rows] = await pool.query<TableRow[]>(
    `SELECT TABLE_NAME
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = ?
       AND TABLE_TYPE = 'BASE TABLE'
     ORDER BY TABLE_NAME`,
    [schemaName],
  );
  return rows.map((r) => r.TABLE_NAME);
}

async function fetchCreateTable(
  pool: Connection,
  tableName: string,
): Promise<string> {
  const [rows] = await pool.query<ShowCreateRow[]>(
    "SHOW CREATE TABLE ??",
    [tableName],
  );
  const ddl = rows[0]?.["Create Table"];
  if (!ddl) {
    throw new Error(`SHOW CREATE TABLE returned no DDL for ${tableName}`);
  }
  return ddl;
}

async function fetchColumns(
  pool: Connection,
  schemaName: string,
  tableName: string,
): Promise<DiscoveredTable["columns"]> {
  const [rows] = await pool.query<ColumnRow[]>(
    `SELECT COLUMN_NAME, ORDINAL_POSITION
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ?
       AND TABLE_NAME = ?
     ORDER BY ORDINAL_POSITION`,
    [schemaName, tableName],
  );
  return rows.map((r) => ({
    name: r.COLUMN_NAME,
    ordinalPosition: r.ORDINAL_POSITION,
  }));
}

async function fetchForeignKeyRelations(
  pool: Connection,
  schemaName: string,
): Promise<DiscoveredRelation[]> {
  const [rows] = await pool.query<FkRow[]>(
    `SELECT
       k.CONSTRAINT_NAME,
       k.TABLE_NAME,
       k.COLUMN_NAME,
       k.REFERENCED_TABLE_NAME,
       k.REFERENCED_COLUMN_NAME
     FROM information_schema.KEY_COLUMN_USAGE k
     INNER JOIN information_schema.TABLE_CONSTRAINTS tc
       ON tc.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
      AND tc.CONSTRAINT_NAME = k.CONSTRAINT_NAME
      AND tc.TABLE_SCHEMA = k.TABLE_SCHEMA
      AND tc.TABLE_NAME = k.TABLE_NAME
     WHERE k.TABLE_SCHEMA = ?
       AND k.REFERENCED_TABLE_NAME IS NOT NULL
       AND tc.CONSTRAINT_TYPE = 'FOREIGN KEY'
     ORDER BY k.TABLE_NAME, k.ORDINAL_POSITION`,
    [schemaName],
  );

  const relations: DiscoveredRelation[] = [];
  for (const row of rows) {
    relations.push({
      constraintName: row.CONSTRAINT_NAME,
      fromTable: row.TABLE_NAME,
      fromColumn: row.COLUMN_NAME,
      toTable: row.REFERENCED_TABLE_NAME,
      toColumn: row.REFERENCED_COLUMN_NAME,
      direction: "outgoing",
    });
    relations.push({
      constraintName: row.CONSTRAINT_NAME,
      fromTable: row.REFERENCED_TABLE_NAME,
      fromColumn: row.REFERENCED_COLUMN_NAME,
      toTable: row.TABLE_NAME,
      toColumn: row.COLUMN_NAME,
      direction: "incoming",
    });
  }
  return relations;
}

export type {
  DiscoveredSchema,
  DiscoveredTable,
  DiscoveredColumn,
  DiscoveredRelation,
} from "./types.js";