import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { complete, loadAiConfig } from "../ai/ai.service.js";
import { parseTableRelations } from "../data-dictionary/table-relations.js";
import { getDictPool } from "../database/pools.js";
import {
  buildColumnDescriptionMessages,
  COLUMN_DESCRIPTION_BATCH_SIZE,
  validateColumnDescriptions,
  type ColumnDescriptionContext,
  type ExistingColumnDescription,
  type GeneratedColumnDescription,
  type RelatedTableContext,
} from "./column-description.prompt.js";
import {
  releaseDatabaseGeneration,
  reserveDatabaseGeneration,
  type GenerationStart,
  type PreparedDescriptionRun,
} from "./dictionary-agent.service.js";

type DictColumn = {
  id: number;
  name: string;
  description: string | null;
};

type DictTable = {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  relations: ReturnType<typeof parseTableRelations>;
  columns: DictColumn[];
};

type TableRow = RowDataPacket & {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  table_relations: unknown;
};

type ColumnRow = RowDataPacket & {
  id: number;
  table_id: number;
  name: string;
  description: string | null;
};

export async function beginColumnDescriptionGeneration(
  databaseId: number,
): Promise<GenerationStart> {
  if (!reserveDatabaseGeneration(databaseId)) {
    return { status: "already_running" };
  }

  try {
    const prepared = await prepareColumnDescriptionGeneration(databaseId);
    if (prepared.status === "not_found") {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }
    if (prepared.status === "idle") {
      releaseDatabaseGeneration(databaseId);
      console.log("Column description generation completed.");
      return { status: "completed", databaseId, pending: 0 };
    }

    loadAiConfig();

    void prepared
      .run()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`Column description generation stopped. ${message}`);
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

export async function prepareColumnDescriptionGeneration(
  databaseId: number,
): Promise<PreparedDescriptionRun> {
  const tables = await loadTables(getDictPool(), databaseId);
  if (tables === null) {
    return { status: "not_found" };
  }

  const work = tables.filter((table) =>
    table.columns.some((column) => isEmptyDescription(column.description)),
  );
  const pending = work.reduce(
    (count, table) =>
      count +
      table.columns.filter((column) => isEmptyDescription(column.description)).length,
    0,
  );
  if (pending === 0) {
    return { status: "idle" };
  }

  const tablesById = new Map(tables.map((table) => [table.id, table]));
  return {
    status: "ready",
    pending,
    run: () => runGeneration(work, tablesById),
  };
}

async function runGeneration(
  tables: DictTable[],
  tablesById: Map<number, DictTable>,
): Promise<boolean> {
  for (let index = 0; index < tables.length; index += 1) {
    const table = tables[index];
    const undefinedColumns = table.columns.filter((column) =>
      isEmptyDescription(column.description),
    );
    const relatedTables = relatedTableContexts(table, tablesById);
    const batches = chunk(undefinedColumns, COLUMN_DESCRIPTION_BATCH_SIZE);

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
      const batch = batches[batchIndex];
      const label = `[${index + 1}/${tables.length}] ${table.name} batch ${batchIndex + 1}/${batches.length}`;
      const names = batch.map((column) => column.name);

      try {
        const descriptions = await describeBatch(
          label,
          {
            tableName: table.name,
            ddl: table.ddl,
            description: blankToNull(table.description),
            relatedTables,
            existingColumns: describedColumns(table.columns),
            targetColumns: names,
          },
          names,
        );
        await persistBatch(table, batch, descriptions);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`${label} — failed: ${message}`);
        console.error("Column description generation stopped.");
        return false;
      }
    }
  }

  console.log("Column description generation completed.");
  return true;
}

async function describeBatch(
  label: string,
  context: ColumnDescriptionContext,
  names: string[],
): Promise<GeneratedColumnDescription[]> {
  const messages = buildColumnDescriptionMessages(context);
  try {
    return validateColumnDescriptions(await complete(messages), names);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.log(`${label} — failed: ${message}. Retrying once.`);
    return validateColumnDescriptions(await complete(messages), names);
  }
}

async function persistBatch(
  table: DictTable,
  batch: DictColumn[],
  descriptions: GeneratedColumnDescription[],
): Promise<void> {
  const columnsByName = new Map(batch.map((column) => [column.name, column]));
  for (const result of descriptions) {
    const column = columnsByName.get(result.column);
    if (!column || result.description === null) {
      console.log(`${table.name}.${result.column} — ambiguous, left undefined`);
      continue;
    }

    const saved = await persistDescription(column.id, result.description);
    if (!saved) {
      console.log(`${table.name}.${result.column} — skipped`);
      continue;
    }

    column.description = result.description;
    console.log(`${table.name}.${result.column} — generated`);
  }
}

function relatedTableContexts(
  table: DictTable,
  tablesById: Map<number, DictTable>,
): RelatedTableContext[] {
  const related: RelatedTableContext[] = [];
  const seen = new Set<number>();

  for (const relation of table.relations) {
    if (seen.has(relation.table_id)) {
      continue;
    }
    seen.add(relation.table_id);

    const relatedTable = tablesById.get(relation.table_id);
    if (!relatedTable) {
      throw new Error(
        `Related table ${relation.table_id} for ${table.name} is missing from the dictionary`,
      );
    }
    related.push({
      name: relatedTable.name,
      ddl: relatedTable.ddl,
      description: blankToNull(relatedTable.description),
    });
  }

  return related;
}

function describedColumns(columns: DictColumn[]): ExistingColumnDescription[] {
  return columns.flatMap((column) => {
    const description = blankToNull(column.description);
    if (description === null) {
      return [];
    }
    return [{ name: column.name, description }];
  });
}

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

async function loadTables(pool: Pool, databaseId: number): Promise<DictTable[] | null> {
  const [databases] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  if (databases.length === 0) {
    return null;
  }

  const [tableRows] = await pool.query<TableRow[]>(
    `SELECT id, name, ddl, description, table_relations
     FROM \`tables\`
     WHERE database_id = ?
     ORDER BY id`,
    [databaseId],
  );
  const [columnRows] = await pool.query<ColumnRow[]>(
    `SELECT c.id, c.table_id, c.name, c.description
     FROM table_columns c
     INNER JOIN \`tables\` t ON t.id = c.table_id
     WHERE t.database_id = ?
     ORDER BY t.id, c.ordinal_position`,
    [databaseId],
  );

  const columnsByTable = new Map<number, DictColumn[]>();
  for (const row of columnRows) {
    const tableId = Number(row.table_id);
    const columns = columnsByTable.get(tableId) ?? [];
    columns.push({
      id: Number(row.id),
      name: row.name,
      description: row.description,
    });
    columnsByTable.set(tableId, columns);
  }

  return tableRows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    ddl: row.ddl,
    description: row.description,
    relations: parseTableRelations(row.table_relations),
    columns: columnsByTable.get(Number(row.id)) ?? [],
  }));
}

async function persistDescription(
  columnId: number,
  description: string,
): Promise<boolean> {
  const [result] = await getDictPool().query<ResultSetHeader>(
    `UPDATE table_columns
     SET description = ?, description_source = 'ai'
     WHERE id = ?
       AND (description IS NULL OR TRIM(description) = '')`,
    [description, columnId],
  );
  return result.affectedRows === 1;
}

function isEmptyDescription(description: string | null): boolean {
  return description === null || description.trim() === "";
}

function blankToNull(description: string | null): string | null {
  if (description === null) {
    return null;
  }
  const trimmed = description.trim();
  return trimmed === "" ? null : trimmed;
}
