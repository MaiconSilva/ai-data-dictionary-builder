import type { RowDataPacket } from "mysql2/promise";
import { getDictPool } from "../database/pools.js";
import { parseTableRelations } from "../data-dictionary/table-relations.js";
import { embedQuery, loadEmbeddingConfig } from "../embeddings/embedding.service.js";
import { cosineSimilarity } from "./similarity.service.js";

const TOP_TABLES = 5;
const CONTEXT_CHAR_LIMIT = 60_000;

export type RetrievedTableRef = {
  id: number;
  name: string;
};

export type SchemaCatalogEntry = {
  name: string;
  columns: string[];
};

export type RetrievalResult = {
  databaseName: string;
  context: string;
  tables: RetrievedTableRef[];
  catalog: SchemaCatalogEntry[];
};

type TableRow = RowDataPacket & {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  table_relations: unknown;
  embedding: unknown;
  embedding_model: string | null;
};

type ColumnRow = RowDataPacket & {
  table_id: number;
  name: string;
  ordinal_position: number;
  description: string | null;
};

type DatabaseRow = RowDataPacket & {
  id: number;
  name: string;
};

type LoadedColumn = {
  name: string;
  ordinalPosition: number;
  description: string | null;
};

type LoadedTable = {
  id: number;
  name: string;
  ddl: string;
  description: string | null;
  relations: unknown;
  columns: LoadedColumn[];
  embedding: number[] | null;
};

type PickReason = "semantic" | "exact" | "related";

type TablePick = {
  table: LoadedTable;
  reasons: Set<PickReason>;
  score: number;
};

export function mentionsTableName(question: string, tableName: string): boolean {
  const trimmed = tableName.trim();
  if (trimmed === "") {
    return false;
  }
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
    "iu",
  );
  return pattern.test(question);
}

export async function retrieveDatabaseContext(
  databaseId: number,
  question: string,
): Promise<RetrievalResult | null> {
  const query = question.trim();
  if (query === "") {
    throw new Error("Cannot retrieve context for an empty question");
  }

  const pool = getDictPool();
  const [databases] = await pool.query<DatabaseRow[]>(
    "SELECT id, name FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  const database = databases[0];
  if (!database) {
    return null;
  }

  const config = loadEmbeddingConfig();
  const [tableRows] = await pool.query<TableRow[]>(
    `SELECT id, name, ddl, description, table_relations, embedding, embedding_model
     FROM \`tables\`
     WHERE database_id = ?
     ORDER BY name`,
    [databaseId],
  );

  const columnsByTable = await loadColumns(
    tableRows.map((row) => Number(row.id)),
  );
  const tables = tableRows.map((row) =>
    toLoadedTable(row, columnsByTable, config.model, config.dimensions),
  );
  const byId = new Map(tables.map((table) => [table.id, table]));
  const semantic = await rankTables(tables, query);
  const ordered = orderTables(tables, byId, semantic, query);
  const fitted = fitContext(ordered);

  console.log(
    `Chat retrieval for database ${databaseId}: ${
      fitted.tables.map((table) => table.name).join(", ") || "no tables"
    }`,
  );

  return {
    databaseName: database.name,
    context: fitted.context,
    tables: fitted.tables.map((table) => ({ id: table.id, name: table.name })),
    catalog: tables.map((table) => ({
      name: table.name,
      columns: table.columns.map((column) => column.name),
    })),
  };
}

async function loadColumns(tableIds: number[]): Promise<Map<number, LoadedColumn[]>> {
  const grouped = new Map<number, LoadedColumn[]>();
  if (tableIds.length === 0) {
    return grouped;
  }

  const placeholders = tableIds.map(() => "?").join(", ");
  const [rows] = await getDictPool().query<ColumnRow[]>(
    `SELECT table_id, name, ordinal_position, description
     FROM table_columns
     WHERE table_id IN (${placeholders})
     ORDER BY table_id, ordinal_position, name`,
    tableIds,
  );
  for (const row of rows) {
    const tableId = Number(row.table_id);
    const columns = grouped.get(tableId) ?? [];
    columns.push({
      name: row.name,
      ordinalPosition: Number(row.ordinal_position),
      description: row.description,
    });
    grouped.set(tableId, columns);
  }
  return grouped;
}

function toLoadedTable(
  row: TableRow,
  columnsByTable: Map<number, LoadedColumn[]>,
  model: string,
  dimensions: number,
): LoadedTable {
  return {
    id: Number(row.id),
    name: row.name,
    ddl: row.ddl,
    description: row.description,
    relations: row.table_relations,
    columns: columnsByTable.get(Number(row.id)) ?? [],
    embedding: readStoredEmbedding(row.embedding, row.embedding_model, model, dimensions),
  };
}

function readStoredEmbedding(
  value: unknown,
  model: string | null,
  expectedModel: string,
  dimensions: number,
): number[] | null {
  if (model !== expectedModel) {
    return null;
  }

  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed) || parsed.length !== dimensions) {
    return null;
  }

  const vector: number[] = [];
  for (const item of parsed) {
    if (typeof item !== "number" || !Number.isFinite(item)) {
      return null;
    }
    vector.push(item);
  }
  return vector;
}

async function rankTables(
  tables: LoadedTable[],
  question: string,
): Promise<Array<{ table: LoadedTable; score: number }>> {
  const embedded = tables.filter((table) => table.embedding !== null);
  if (embedded.length === 0) {
    return [];
  }

  const queryVector = await embedQuery(question);
  const scored: Array<{ table: LoadedTable; score: number }> = [];
  for (const table of embedded) {
    if (table.embedding === null) {
      continue;
    }
    try {
      const score = cosineSimilarity(queryVector, table.embedding);
      if (Number.isFinite(score)) {
        scored.push({ table, score });
      }
    } catch {
      // A stored vector that cannot be compared is ignored.
    }
  }
  scored.sort(
    (left, right) =>
      right.score - left.score || left.table.name.localeCompare(right.table.name),
  );
  return scored.slice(0, TOP_TABLES);
}

function orderTables(
  tables: LoadedTable[],
  byId: Map<number, LoadedTable>,
  semantic: Array<{ table: LoadedTable; score: number }>,
  question: string,
): TablePick[] {
  const picks = new Map<number, TablePick>();
  const add = (table: LoadedTable, reason: PickReason, score: number) => {
    const current = picks.get(table.id);
    if (!current) {
      picks.set(table.id, { table, reasons: new Set([reason]), score });
      return;
    }
    current.reasons.add(reason);
    current.score = Math.max(current.score, score);
  };

  for (const hit of semantic) {
    add(hit.table, "semantic", hit.score);
  }
  for (const table of tables) {
    if (mentionsTableName(question, table.name)) {
      add(table, "exact", picks.get(table.id)?.score ?? 0);
    }
  }

  const seeds = [...picks.values()];
  for (const seed of seeds) {
    for (const relatedId of relatedTableIds(seed.table, byId)) {
      const related = byId.get(relatedId);
      if (!related) {
        continue;
      }
      add(related, "related", seed.score);
    }
  }

  return [...picks.values()].sort((left, right) => {
    const byRank = pickRank(left) - pickRank(right);
    if (byRank !== 0) {
      return byRank;
    }
    const byScore = right.score - left.score;
    if (byScore !== 0) {
      return byScore;
    }
    return left.table.name.localeCompare(right.table.name);
  });
}

function relatedTableIds(table: LoadedTable, byId: Map<number, LoadedTable>): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const relation of parseTableRelations(table.relations)) {
    if (relation.table_id === table.id || seen.has(relation.table_id)) {
      continue;
    }
    if (!byId.has(relation.table_id)) {
      continue;
    }
    seen.add(relation.table_id);
    ids.push(relation.table_id);
  }
  return ids;
}

function pickRank(pick: TablePick): number {
  const exact = pick.reasons.has("exact");
  const semantic = pick.reasons.has("semantic");
  if (exact && semantic) {
    return 0;
  }
  if (exact) {
    return 1;
  }
  if (semantic) {
    return 2;
  }
  return 3;
}

function fitContext(ordered: TablePick[]): { context: string; tables: LoadedTable[] } {
  const blocks: string[] = [];
  const tables: LoadedTable[] = [];
  let used = 0;

  for (const pick of ordered) {
    const rendered = renderTable(pick.table);
    const fullCost = blockCost(rendered.full, blocks.length);
    if (used + fullCost <= CONTEXT_CHAR_LIMIT) {
      blocks.push(rendered.full);
      tables.push(pick.table);
      used += fullCost;
      continue;
    }
    const compactCost = blockCost(rendered.compact, blocks.length);
    if (used + compactCost <= CONTEXT_CHAR_LIMIT) {
      blocks.push(rendered.compact);
      tables.push(pick.table);
      used += compactCost;
    }
  }

  if (tables.length === 0 && ordered.length > 0) {
    const first = ordered[0].table;
    blocks.push(renderTable(first).compact.slice(0, CONTEXT_CHAR_LIMIT));
    tables.push(first);
  }

  const names = tables.map((table) => table.name);
  const context =
    blocks.length === 0
      ? ""
      : [`Tables in this context: ${names.join(", ")}`, ...blocks].join("\n\n");
  return { context, tables };
}

function blockCost(block: string, existing: number): number {
  return block.length + (existing > 0 ? 2 : 0);
}

function renderTable(table: LoadedTable): { full: string; compact: string } {
  const columns = table.columns
    .map(
      (column) =>
        `- ${column.name}: ${blankToText(column.description) ?? "No description"}`,
    )
    .join("\n");
  const head = [
    `Table: ${table.name}`,
    `Description: ${blankToText(table.description) ?? "No description"}`,
    "",
    "Columns:",
    columns || "- No columns",
  ].join("\n");
  const ddl = table.ddl.trim();
  return {
    full: `${head}\n\nDDL:\n${ddl}`,
    compact: `${head}\n\nDDL:\nOmitted because it exceeds the context limit. Use the column names documented above.`,
  };
}

function blankToText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}
