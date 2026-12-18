import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { complete, loadAiConfig } from "../ai/ai.service.js";
import type { ChatMessage } from "../ai/ai.types.js";
import { parseTableRelations, type StoredTableRelation } from "../data-dictionary/table-relations.js";
import { getDictPool } from "../database/pools.js";
import {
  backfillColumnDescriptionSources,
  type DescriptionSource,
} from "./common-column-description.service.js";
import {
  COLUMN_DESCRIPTION_BATCH_SIZE,
  type RelatedTableContext,
} from "./column-description.prompt.js";
import {
  buildColumnRefinementMessages,
  validateColumnRefinement,
  type ColumnRefinementDecision,
} from "./column-refinement.prompt.js";
import {
  releaseDatabaseGeneration,
  reserveDatabaseGeneration,
} from "./dictionary-agent.service.js";
import {
  buildDescriptionContext,
  type DescriptionRelationInput,
} from "./table-description.prompt.js";
import {
  buildTableRefinementMessages,
  validateTableRefinement,
  type TableRefinementContext,
  type TableRefinementDecision,
} from "./table-refinement.prompt.js";

export type RefinementCounts = {
  analyzed: number;
  updated: number;
  kept: number;
  needsClarification: number;
};

export type RefinementSummary = {
  tables: RefinementCounts;
  columns: RefinementCounts;
};

export type RefinementStart =
  | { status: "not_found" }
  | { status: "already_running" }
  | { status: "completed"; databaseId: number; tables: number; columns: number }
  | { status: "started"; databaseId: number; tables: number; columns: number };

type SnapshotColumn = {
  id: number;
  name: string;
  description: string | null;
  descriptionSource: DescriptionSource | null;
};

type SnapshotTable = {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  relations: StoredTableRelation[];
  columns: SnapshotColumn[];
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
  description_source: string | null;
};

export async function beginDescriptionRefinement(
  databaseId: number,
): Promise<RefinementStart> {
  if (!reserveDatabaseGeneration(databaseId)) {
    return { status: "already_running" };
  }

  try {
    const pool = getDictPool();
    if (!(await databaseExists(pool, databaseId))) {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }

    await backfillColumnDescriptionSources(databaseId);
    const snapshot = await loadTables(pool, databaseId);
    if (snapshot === null) {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }

    const tables = snapshot.filter((table) => blankToNull(table.description) !== null).length;
    const columns = snapshot.reduce(
      (count, table) => count + table.columns.filter(isRefinableColumn).length,
      0,
    );
    if (tables === 0 && columns === 0) {
      releaseDatabaseGeneration(databaseId);
      console.log("Description refinement completed.");
      logSummary({ tables: emptyCounts(), columns: emptyCounts() });
      return { status: "completed", databaseId, tables: 0, columns: 0 };
    }

    loadAiConfig();

    void runRefinement(databaseId, snapshot)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`Description refinement stopped. ${message}`);
      })
      .finally(() => {
        releaseDatabaseGeneration(databaseId);
      });

    return { status: "started", databaseId, tables, columns };
  } catch (error) {
    releaseDatabaseGeneration(databaseId);
    throw error;
  }
}

export async function runDescriptionRefinement(databaseId: number): Promise<void> {
  const pool = getDictPool();
  if (!(await databaseExists(pool, databaseId))) {
    console.error("Description refinement stopped. Database not found");
    return;
  }

  await backfillColumnDescriptionSources(databaseId);
  const snapshot = await loadTables(pool, databaseId);
  if (snapshot === null) {
    console.error("Description refinement stopped. Database not found");
    return;
  }

  const tables = snapshot.filter((table) => blankToNull(table.description) !== null).length;
  const columns = snapshot.reduce(
    (count, table) => count + table.columns.filter(isRefinableColumn).length,
    0,
  );
  if (tables === 0 && columns === 0) {
    console.log("Description refinement completed.");
    logSummary({ tables: emptyCounts(), columns: emptyCounts() });
    return;
  }

  await runRefinement(databaseId, snapshot);
}

async function runRefinement(
  databaseId: number,
  tableSnapshot: SnapshotTable[],
): Promise<void> {
  const summary: RefinementSummary = {
    tables: emptyCounts(),
    columns: emptyCounts(),
  };

  try {
    console.log("Description refinement — table descriptions");
    const tablesById = new Map(tableSnapshot.map((table) => [table.id, table]));
    await refineTables(tableSnapshot, tablesById, summary.tables);

    console.log("Description refinement — column descriptions");
    const columnSnapshot = await loadTables(getDictPool(), databaseId);
    if (columnSnapshot === null) {
      throw new Error("Database not found");
    }
    await refineColumns(columnSnapshot, summary.columns);
    console.log("Description refinement completed.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error(`Description refinement stopped. ${message}`);
  }

  logSummary(summary);
}

async function refineTables(
  tables: SnapshotTable[],
  tablesById: Map<number, SnapshotTable>,
  counts: RefinementCounts,
): Promise<void> {
  const pending = tables.filter((table) => blankToNull(table.description) !== null);
  for (let index = 0; index < pending.length; index += 1) {
    const table = pending[index];
    const label = `[${index + 1}/${pending.length}] ${table.name}`;

    let context: TableRefinementContext;
    try {
      context = tableContext(table, tablesById);
    } catch (error) {
      console.error(`${label} — failed: ${errorMessage(error)}`);
      continue;
    }

    let decision: TableRefinementDecision;
    try {
      decision = await withOneRetry(label, () =>
        review(buildTableRefinementMessages(context), (raw) => validateTableRefinement(raw)),
      );
    } catch (error) {
      console.error(`${label} — failed: ${errorMessage(error)}`);
      continue;
    }

    await applyTableDecision(table, decision, counts, label);
  }
}

async function refineColumns(
  tables: SnapshotTable[],
  counts: RefinementCounts,
): Promise<void> {
  const work = tables.filter((table) => table.columns.some(isRefinableColumn));
  const tablesById = new Map(tables.map((table) => [table.id, table]));

  for (let index = 0; index < work.length; index += 1) {
    const table = work[index];
    const targets = table.columns.filter(isRefinableColumn);
    const batches = chunk(targets, COLUMN_DESCRIPTION_BATCH_SIZE);

    try {
      relatedTableContexts(table, tablesById);
    } catch (error) {
      console.error(
        `[${index + 1}/${work.length}] ${table.name} — failed: ${errorMessage(error)}`,
      );
      continue;
    }

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
      const batch = batches[batchIndex];
      const label = `[${index + 1}/${work.length}] ${table.name} batch ${batchIndex + 1}/${batches.length}`;
      const names = batch.map((column) => column.name);

      let decisions: ColumnRefinementDecision[];
      try {
        const context = columnContext(table, tablesById, batch);
        decisions = await withOneRetry(label, () =>
          review(buildColumnRefinementMessages(context), (raw) =>
            validateColumnRefinement(raw, names),
          ),
        );
      } catch (error) {
        console.error(`${label} — failed: ${errorMessage(error)}`);
        continue;
      }

      const columnsByName = new Map(batch.map((column) => [column.name, column]));
      for (const decision of decisions) {
        const column = columnsByName.get(decision.column);
        if (!column) {
          continue;
        }
        await applyColumnDecision(table.name, column, decision, counts);
      }
    }
  }
}

async function review<T>(
  messages: ChatMessage[],
  validate: (raw: string) => T,
): Promise<T> {
  return validate(await complete(messages));
}

async function withOneRetry<T>(label: string, attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    console.log(`${label} — failed: ${errorMessage(error)}. Retrying once.`);
    return attempt();
  }
}

async function applyTableDecision(
  table: SnapshotTable,
  decision: TableRefinementDecision,
  counts: RefinementCounts,
  label: string,
): Promise<void> {
  const current = blankToNull(table.description);
  if (current === null) {
    return;
  }

  if (decision.action === "needs_clarification") {
    counts.analyzed += 1;
    counts.needsClarification += 1;
    console.log(`${label} — needs clarification${formatNote(decision.description)}`);
    return;
  }

  if (decision.action === "keep" || decision.description === null || decision.description === current) {
    counts.analyzed += 1;
    counts.kept += 1;
    console.log(`${label} — kept`);
    return;
  }

  try {
    const saved = await persistTableDescription(table.id, table.description, decision.description);
    if (!saved) {
      console.log(`${label} — skipped`);
      return;
    }
  } catch (error) {
    console.error(`${label} — failed: ${errorMessage(error)}`);
    return;
  }

  counts.analyzed += 1;
  counts.updated += 1;
  console.log(`${label} — updated`);
}

async function applyColumnDecision(
  tableName: string,
  column: SnapshotColumn,
  decision: ColumnRefinementDecision,
  counts: RefinementCounts,
): Promise<void> {
  const label = `${tableName}.${column.name}`;
  const current = blankToNull(column.description);
  if (current === null) {
    return;
  }

  if (decision.action === "needs_clarification") {
    counts.analyzed += 1;
    counts.needsClarification += 1;
    console.log(`${label} — needs clarification${formatNote(decision.description)}`);
    return;
  }

  if (decision.action === "keep" || decision.description === null || decision.description === current) {
    counts.analyzed += 1;
    counts.kept += 1;
    console.log(`${label} — kept`);
    return;
  }

  try {
    const saved = await persistColumnDescription(column.id, column.description, decision.description);
    if (!saved) {
      console.log(`${label} — skipped`);
      return;
    }
  } catch (error) {
    console.error(`${label} — failed: ${errorMessage(error)}`);
    return;
  }

  counts.analyzed += 1;
  counts.updated += 1;
  console.log(`${label} — updated`);
}

function tableContext(
  table: SnapshotTable,
  tablesById: Map<number, SnapshotTable>,
): TableRefinementContext {
  const description = blankToNull(table.description);
  if (description === null) {
    throw new Error(`Table ${table.name} has no description`);
  }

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

  const base = buildDescriptionContext(table.name, table.ddl, relations);
  const byName = new Map(
    [...tablesById.values()].map((item) => [item.name, item]),
  );

  return {
    tableName: table.name,
    ddl: table.ddl,
    description,
    columns: table.columns.map((column) => ({
      name: column.name,
      description: blankToNull(column.description),
    })),
    relationships: base.relationships,
    relatedTables: base.relatedTables.map((related) => {
      const snapshot = byName.get(related.name);
      return {
        name: related.name,
        ddl: related.ddl,
        description: snapshot ? blankToNull(snapshot.description) : null,
      };
    }),
  };
}

function columnContext(
  table: SnapshotTable,
  tablesById: Map<number, SnapshotTable>,
  targets: SnapshotColumn[],
): {
  tableName: string;
  ddl: string;
  description: string | null;
  relatedTables: RelatedTableContext[];
  columns: Array<{ name: string; description: string }>;
  targets: Array<{ name: string; description: string }>;
} {
  return {
    tableName: table.name,
    ddl: table.ddl,
    description: blankToNull(table.description),
    relatedTables: relatedTableContexts(table, tablesById),
    columns: describedColumns(table.columns),
    targets: targets.map((column) => ({
      name: column.name,
      description: blankToNull(column.description) ?? "",
    })),
  };
}

function relatedTableContexts(
  table: SnapshotTable,
  tablesById: Map<number, SnapshotTable>,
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

function describedColumns(
  columns: SnapshotColumn[],
): Array<{ name: string; description: string }> {
  return columns.flatMap((column) => {
    const description = blankToNull(column.description);
    if (description === null) {
      return [];
    }
    return [{ name: column.name, description }];
  });
}

function isRefinableColumn(column: SnapshotColumn): boolean {
  return column.descriptionSource === "ai" && blankToNull(column.description) !== null;
}

async function databaseExists(pool: Pool, databaseId: number): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  return rows.length > 0;
}

async function loadTables(
  pool: Pool,
  databaseId: number,
): Promise<SnapshotTable[] | null> {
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
    `SELECT c.id, c.table_id, c.name, c.description, c.description_source
     FROM table_columns c
     INNER JOIN \`tables\` t ON t.id = c.table_id
     WHERE t.database_id = ?
     ORDER BY t.id, c.ordinal_position`,
    [databaseId],
  );

  const columnsByTable = new Map<number, SnapshotColumn[]>();
  for (const row of columnRows) {
    const tableId = Number(row.table_id);
    const columns = columnsByTable.get(tableId) ?? [];
    columns.push({
      id: Number(row.id),
      name: row.name,
      description: row.description,
      descriptionSource: readSource(row.description_source),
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

async function persistTableDescription(
  tableId: number,
  current: string | null,
  description: string,
): Promise<boolean> {
  const [result] = await getDictPool().query<ResultSetHeader>(
    `UPDATE \`tables\`
     SET description = ?, version = version + 1
     WHERE id = ?
       AND description <=> ?`,
    [description, tableId, current],
  );
  return result.affectedRows === 1;
}

async function persistColumnDescription(
  columnId: number,
  current: string | null,
  description: string,
): Promise<boolean> {
  const [result] = await getDictPool().query<ResultSetHeader>(
    `UPDATE table_columns
     SET description = ?, version = version + 1
     WHERE id = ?
       AND description <=> ?
       AND description_source = 'ai'`,
    [description, columnId, current],
  );
  return result.affectedRows === 1;
}

function readSource(value: string | null): DescriptionSource | null {
  if (value === "rule" || value === "ai" || value === "human") {
    return value;
  }
  return null;
}

function blankToNull(description: string | null): string | null {
  if (description === null) {
    return null;
  }
  const trimmed = description.trim();
  return trimmed === "" ? null : trimmed;
}

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

function emptyCounts(): RefinementCounts {
  return { analyzed: 0, updated: 0, kept: 0, needsClarification: 0 };
}

function formatNote(note: string | null): string {
  if (note === null) {
    return "";
  }
  const compact = note.replace(/\s+/g, " ").trim();
  return compact === "" ? "" : `: ${compact.slice(0, 240)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function logSummary(summary: RefinementSummary): void {
  console.log(JSON.stringify(summary, null, 2));
}
