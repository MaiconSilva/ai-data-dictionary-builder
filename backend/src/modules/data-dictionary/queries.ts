import type { Pool, RowDataPacket } from "mysql2/promise";
import { parseTableRelations } from "./table-relations.js";

export type DatabaseSummary = {
  id: number;
  name: string;
  host: string | null;
  port: number;
  schemaName: string | null;
  hasCredentials: boolean;
  imported: boolean;
};

export type TableSummary = {
  id: number;
  name: string;
  status: string;
  version: number;
  description: string | null;
};

export type ColumnRow = {
  id: number;
  name: string;
  ordinalPosition: number;
  description: string | null;
  status: string;
  version: number;
};

export type RelatedTable = {
  id: number;
  name: string;
  direction: "outgoing" | "incoming";
  constraintName: string;
  column: string;
  relatedColumn: string;
};

export type TableDetail = {
  id: number;
  databaseId: number;
  name: string;
  ddl: string;
  description: string | null;
  status: string;
  version: number;
  columns: ColumnRow[];
  relatedTables: RelatedTable[];
};

type DbRow = RowDataPacket & {
  id: number;
  name: string;
  host: string | null;
  port: number;
  schema_name: string | null;
  has_credentials: number;
  imported: number;
};

type TableListRow = RowDataPacket & {
  id: number;
  name: string;
  status: string;
  version: number;
  description: string | null;
};

type TableDetailRow = RowDataPacket & {
  id: number;
  database_id: number;
  name: string;
  ddl: string;
  description: string | null;
  status: string;
  version: number;
  table_relations: unknown;
};

type ColRow = RowDataPacket & {
  id: number;
  name: string;
  ordinal_position: number;
  description: string | null;
  status: string;
  version: number;
};

type NameRow = RowDataPacket & {
  id: number;
  name: string;
};

export async function listDatabases(pool: Pool): Promise<DatabaseSummary[]> {
  const [rows] = await pool.query<DbRow[]>(
    `SELECT
       d.id,
       d.name,
       d.host,
       d.port,
       d.schema_name,
       (d.credentials_encrypted IS NOT NULL) AS has_credentials,
       EXISTS(SELECT 1 FROM \`tables\` t WHERE t.database_id = d.id) AS imported
     FROM \`databases\` d
     ORDER BY d.id DESC`,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    host: r.host,
    port: Number(r.port),
    schemaName: r.schema_name,
    hasCredentials: Number(r.has_credentials) === 1,
    imported: Number(r.imported) === 1,
  }));
}

export async function listTablesForDatabase(
  pool: Pool,
  databaseId: number,
): Promise<TableSummary[] | null> {
  const [dbRows] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  if (dbRows.length === 0) {
    return null;
  }

  const [rows] = await pool.query<TableListRow[]>(
    `SELECT id, name, status, version, description
     FROM \`tables\`
     WHERE database_id = ?
     ORDER BY name`,
    [databaseId],
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    version: r.version,
    description: r.description,
  }));
}

export async function getTableDetail(
  pool: Pool,
  tableId: number,
): Promise<TableDetail | null> {
  const [tableRows] = await pool.query<TableDetailRow[]>(
    `SELECT id, database_id, name, ddl, description, status, version, table_relations
     FROM \`tables\`
     WHERE id = ?
     LIMIT 1`,
    [tableId],
  );
  const table = tableRows[0];
  if (!table) {
    return null;
  }

  const [colRows] = await pool.query<ColRow[]>(
    `SELECT id, name, ordinal_position, description, status, version
     FROM table_columns
     WHERE table_id = ?
     ORDER BY ordinal_position`,
    [tableId],
  );

  const stored = parseTableRelations(table.table_relations);
  const relatedIds = [...new Set(stored.map((rel) => rel.table_id))];
  const names = await loadTableNames(pool, relatedIds);

  const relatedTables: RelatedTable[] = stored
    .flatMap((rel) => {
      const name = names.get(rel.table_id);
      if (!name) {
        return [];
      }
      return [
        {
          id: rel.table_id,
          name,
          direction: rel.direction,
          constraintName: rel.constraint_name,
          column: rel.column_name,
          relatedColumn: rel.related_column_name,
        },
      ];
    })
    .sort((a, b) => {
      const byDirection = a.direction.localeCompare(b.direction);
      if (byDirection !== 0) {
        return byDirection;
      }
      const byConstraint = a.constraintName.localeCompare(b.constraintName);
      if (byConstraint !== 0) {
        return byConstraint;
      }
      return a.column.localeCompare(b.column);
    });

  return {
    id: table.id,
    databaseId: table.database_id,
    name: table.name,
    ddl: table.ddl,
    description: table.description,
    status: table.status,
    version: table.version,
    columns: colRows.map((c) => ({
      id: c.id,
      name: c.name,
      ordinalPosition: c.ordinal_position,
      description: c.description,
      status: c.status,
      version: c.version,
    })),
    relatedTables,
  };
}

async function loadTableNames(
  pool: Pool,
  ids: number[],
): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  if (ids.length === 0) {
    return names;
  }

  const placeholders = ids.map(() => "?").join(", ");
  const [rows] = await pool.query<NameRow[]>(
    `SELECT id, name FROM \`tables\` WHERE id IN (${placeholders})`,
    ids,
  );
  for (const row of rows) {
    names.set(row.id, row.name);
  }
  return names;
}
