import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { complete, loadAiConfig } from "../ai/ai.service.js";
import { getDictPool } from "../database/pools.js";
import { parseTableRelations } from "../data-dictionary/table-relations.js";
import {
  buildDescriptionContext,
  buildTableDescriptionMessages,
  validateTableDescription,
  type DescriptionRelationInput,
  type TableDescriptionContext,
} from "./table-description.prompt.js";

export type GenerationStart =
  | { status: "not_found" }
  | { status: "already_running" }
  | { status: "completed"; databaseId: number; pending: 0 }
  | { status: "started"; databaseId: number; pending: number };

export type PreparedDescriptionRun =
  | { status: "not_found" }
  | { status: "idle" }
  | { status: "ready"; pending: number; run: () => Promise<boolean> };

type DictTable = {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  relations: ReturnType<typeof parseTableRelations>;
};

type TableRow = RowDataPacket & {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  table_relations: unknown;
};

const TABLE_DESCRIPTION_ATTEMPTS = 3;

const runningDatabases = new Set<number>();

export function reserveDatabaseGeneration(databaseId: number): boolean {
  if (runningDatabases.has(databaseId)) {
    return false;
  }
  runningDatabases.add(databaseId);
  return true;
}

export function releaseDatabaseGeneration(databaseId: number): void {
  runningDatabases.delete(databaseId);
}

export async function beginDescriptionGeneration(
  databaseId: number,
): Promise<GenerationStart> {
  if (!reserveDatabaseGeneration(databaseId)) {
    return { status: "already_running" };
  }

  try {
    const prepared = await prepareTableDescriptionGeneration(databaseId);
    if (prepared.status === "not_found") {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }
    if (prepared.status === "idle") {
      releaseDatabaseGeneration(databaseId);
      console.log("Description generation completed.");
      return { status: "completed", databaseId, pending: 0 };
    }

    loadAiConfig();

    void prepared
      .run()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`Description generation stopped. ${message}`);
      })
      .finally(() => {
        releaseDatabaseGeneration(databaseId);
      });

    return { status: "started", databaseId, pending: prepared.pending };
  } catch (error) {
    releaseDatabaseGeneration(databaseId);
    throw error;
  }
}

export async function prepareTableDescriptionGeneration(
  databaseId: number,
): Promise<PreparedDescriptionRun> {
  const tables = await loadTables(getDictPool(), databaseId);
  if (tables === null) {
    return { status: "not_found" };
  }

  const pending = tables.filter((table) => isEmptyDescription(table.description));
  if (pending.length === 0) {
    return { status: "idle" };
  }

  const tablesById = new Map(tables.map((table) => [table.id, table]));
  return {
    status: "ready",
    pending: pending.length,
    run: () => runGeneration(pending, tablesById),
  };
}

async function runGeneration(
  pending: DictTable[],
  tablesById: Map<number, DictTable>,
): Promise<boolean> {
  for (let index = 0; index < pending.length; index += 1) {
    const table = pending[index];
    const label = `[${index + 1}/${pending.length}] ${table.name}`;

    let description: string;
    try {
      description = await describeTable(table, tablesById);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error(`${label} — skipped after ${TABLE_DESCRIPTION_ATTEMPTS} attempts: ${message}`);
      continue;
    }

    const saved = await persistDescription(table.id, description);
    if (saved) {
      console.log(`${label} — generated`);
    } else {
      console.log(`${label} — skipped`);
    }
  }

  console.log("Description generation completed.");
  return true;
}

async function describeTable(
  table: DictTable,
  tablesById: Map<number, DictTable>,
): Promise<string> {
  const messages = buildTableDescriptionMessages(toContext(table, tablesById));
  let lastError: unknown;

  for (let attempt = 1; attempt <= TABLE_DESCRIPTION_ATTEMPTS; attempt += 1) {
    try {
      return validateTableDescription(await complete(messages));
    } catch (error) {
      lastError = error;
      if (attempt < TABLE_DESCRIPTION_ATTEMPTS) {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.log(
          `${table.name} — failed: ${message}. Retrying (${attempt + 1}/${TABLE_DESCRIPTION_ATTEMPTS}).`,
        );
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Unknown error");
}

function toContext(
  table: DictTable,
  tablesById: Map<number, DictTable>,
): TableDescriptionContext {
  const relations: DescriptionRelationInput[] = table.relations.map((relation) => {
    const related = tablesById.get(relation.table_id);
    if (!related) {
      throw new Error(
        `Related table ${relation.table_id} for ${table.name} is missing from the dictionary`,
      );
    }
    return {
      relatedTableId: related.id,
      relatedTableName: related.name,
      relatedTableDdl: related.ddl,
      direction: relation.direction,
      constraintName: relation.constraint_name,
      columnName: relation.column_name,
      relatedColumnName: relation.related_column_name,
    };
  });

  return buildDescriptionContext(table.name, table.ddl, relations);
}

async function loadTables(
  pool: Pool,
  databaseId: number,
): Promise<DictTable[] | null> {
  const [databases] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  if (databases.length === 0) {
    return null;
  }

  const [rows] = await pool.query<TableRow[]>(
    `SELECT id, name, ddl, description, table_relations
     FROM \`tables\`
     WHERE database_id = ?
     ORDER BY id`,
    [databaseId],
  );

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    ddl: row.ddl,
    description: row.description,
    relations: parseTableRelations(row.table_relations),
  }));
}

async function persistDescription(
  tableId: number,
  description: string,
): Promise<boolean> {
  const [result] = await getDictPool().query<ResultSetHeader>(
    `UPDATE \`tables\`
     SET description = ?
     WHERE id = ?
       AND (description IS NULL OR TRIM(description) = '')`,
    [description, tableId],
  );
  return result.affectedRows === 1;
}

function isEmptyDescription(description: string | null): boolean {
  return description === null || description.trim() === "";
}
