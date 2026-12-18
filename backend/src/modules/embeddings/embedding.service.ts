import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureExtractionPipeline, Tensor } from "@huggingface/transformers";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDictPool } from "../database/pools.js";
import { parseTableRelations } from "../data-dictionary/table-relations.js";
import {
  releaseDatabaseGeneration,
  reserveDatabaseGeneration,
} from "../dictionary-agent/dictionary-agent.service.js";
import {
  buildEmbeddingDocument,
  hashEmbeddingDocument,
  splitToFit,
  type EmbeddingColumn,
  type EmbeddingRelatedTable,
} from "./embedding-document.builder.js";

const DEFAULT_EMBEDDING_MODEL = "Xenova/multilingual-e5-small";
const EMBEDDING_DIMENSIONS = 384;
const MAX_INPUT_TOKENS = 512;
const EMBEDDING_MODEL_MAX_LENGTH = 100;
const PASSAGE_PREFIX = "passage: ";
const QUERY_PREFIX = "query: ";

const cacheDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.cache/huggingface",
);

export type EmbeddingRunSummary = {
  databaseId: number;
  analyzed: number;
  generated: number;
  skipped: number;
  failed: number;
};

export type EmbeddingStart =
  | { status: "not_found" }
  | { status: "already_running" }
  | { status: "completed"; summary: EmbeddingRunSummary }
  | { status: "started"; databaseId: number; tables: number };

type EmbeddingConfig = {
  model: string;
  dimensions: number;
};

type TableRow = RowDataPacket & {
  id: number;
  name: string;
  description: string | null;
  table_relations: unknown;
  embedding_model: string | null;
  embedding_hash: string | null;
  has_embedding: number | null;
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

type PlannedTable = {
  id: number;
  name: string;
  document: string;
  documentHash: string;
  current: boolean;
};

type EmbeddingPlan = {
  databaseId: number;
  config: EmbeddingConfig;
  tables: PlannedTable[];
  omitted: number;
};

let loadedExtractor: Promise<FeatureExtractionPipeline> | null = null;
let loadedModelId: string | null = null;
let inferenceTail: Promise<void> = Promise.resolve();

export function loadEmbeddingConfig(): EmbeddingConfig {
  const configured = process.env.EMBEDDING_MODEL;
  const model =
    configured === undefined || configured.trim() === ""
      ? DEFAULT_EMBEDDING_MODEL
      : configured.trim();
  if (model.length > EMBEDDING_MODEL_MAX_LENGTH) {
    throw new Error(
      `EMBEDDING_MODEL must be at most ${EMBEDDING_MODEL_MAX_LENGTH} characters`,
    );
  }
  return { model, dimensions: EMBEDDING_DIMENSIONS };
}

export async function beginEmbeddingGeneration(
  databaseId: number,
): Promise<EmbeddingStart> {
  const config = loadEmbeddingConfig();
  if (!reserveDatabaseGeneration(databaseId)) {
    return { status: "already_running" };
  }

  try {
    const plan = await loadPlan(databaseId, config);
    if (plan === null) {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }
    if (plan.tables.every((table) => table.current)) {
      const summary = unchangedSummary(plan);
      releaseDatabaseGeneration(databaseId);
      logIdle(plan, summary);
      return { status: "completed", summary };
    }

    void executeEmbeddingPlan(plan)
      .then((summary) => {
        console.log("Embedding generation completed.");
        logSummary(summary);
      })
      .catch((error: unknown) => {
        console.error(`Embedding generation stopped. ${errorMessage(error)}`);
      })
      .finally(() => {
        releaseDatabaseGeneration(databaseId);
      });

    return { status: "started", databaseId, tables: plan.tables.length };
  } catch (error) {
    releaseDatabaseGeneration(databaseId);
    throw error;
  }
}

export async function runEmbeddingGeneration(databaseId: number): Promise<void> {
  const config = loadEmbeddingConfig();
  const plan = await loadPlan(databaseId, config);
  if (plan === null) {
    console.error("Embedding generation stopped. Database not found");
    return;
  }
  if (plan.tables.every((table) => table.current)) {
    logIdle(plan, unchangedSummary(plan));
    return;
  }

  const summary = await executeEmbeddingPlan(plan);
  console.log("Embedding generation completed.");
  logSummary(summary);
}

async function loadPlan(
  databaseId: number,
  config: EmbeddingConfig,
): Promise<EmbeddingPlan | null> {
  const pool = getDictPool();
  const [databases] = await pool.query<DatabaseRow[]>(
    "SELECT id, name FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  const database = databases[0];
  if (!database) {
    return null;
  }

  const [tableRows] = await pool.query<TableRow[]>(
    `SELECT id, name, description, table_relations, embedding_model, embedding_hash,
            (JSON_TYPE(embedding) = 'ARRAY' AND JSON_LENGTH(embedding) = ?) AS has_embedding
     FROM \`tables\`
     WHERE database_id = ?
     ORDER BY id`,
    [config.dimensions, databaseId],
  );

  const columnsByTable = await loadColumns(
    pool,
    tableRows.map((row) => Number(row.id)),
  );
  const tablesById = new Map(tableRows.map((row) => [Number(row.id), row]));
  const tables: PlannedTable[] = [];
  let omitted = 0;

  for (const row of tableRows) {
    const description = blankToNull(row.description);
    if (description === null) {
      omitted += 1;
      continue;
    }

    const document = buildEmbeddingDocument({
      databaseName: database.name,
      tableName: row.name,
      description,
      columns: columnsByTable.get(Number(row.id)) ?? [],
      relatedTables: relatedTables(row, tablesById),
    });
    const documentHash = hashEmbeddingDocument(document);
    tables.push({
      id: Number(row.id),
      name: row.name,
      document,
      documentHash,
      current:
        Number(row.has_embedding) === 1 &&
        row.embedding_model === config.model &&
        row.embedding_hash === documentHash,
    });
  }

  return { databaseId, config, tables, omitted };
}

async function executeEmbeddingPlan(plan: EmbeddingPlan): Promise<EmbeddingRunSummary> {
  const summary: EmbeddingRunSummary = {
    databaseId: plan.databaseId,
    analyzed: 0,
    generated: 0,
    skipped: 0,
    failed: 0,
  };
  logOmitted(plan.omitted);
  console.log(tableCountLine("Embedding generation", plan.tables.length));

  let extractor: FeatureExtractionPipeline | null = null;
  if (plan.tables.some((table) => !table.current)) {
    try {
      extractor = await getExtractor(plan.config.model);
    } catch (error) {
      console.error(`Embedding generation stopped. ${errorMessage(error)}`);
      for (const table of plan.tables) {
        summary.analyzed += 1;
        if (table.current) {
          summary.skipped += 1;
        } else {
          summary.failed += 1;
        }
      }
      return summary;
    }
  }

  for (let index = 0; index < plan.tables.length; index += 1) {
    const table = plan.tables[index];
    const label = `[${index + 1}/${plan.tables.length}] ${table.name}`;
    summary.analyzed += 1;
    if (table.current) {
      summary.skipped += 1;
      console.log(`${label} — skipped`);
      continue;
    }
    if (extractor === null) {
      summary.failed += 1;
      console.error(`${label} — failed: Embedding model is not loaded`);
      continue;
    }

    try {
      const embedded = await embedDocument(extractor, table.document, plan.config.dimensions);
      await persistEmbedding(
        table.id,
        embedded.values,
        plan.config.model,
        table.documentHash,
      );
      summary.generated += 1;
      console.log(
        embedded.chunks > 1
          ? `${label} — generated from ${embedded.chunks} chunks`
          : `${label} — generated`,
      );
    } catch (error) {
      summary.failed += 1;
      console.error(`${label} — failed: ${errorMessage(error)}`);
    }
  }

  return summary;
}

async function loadColumns(
  pool: Pool,
  tableIds: number[],
): Promise<Map<number, EmbeddingColumn[]>> {
  const grouped = new Map<number, EmbeddingColumn[]>();
  if (tableIds.length === 0) {
    return grouped;
  }

  const placeholders = tableIds.map(() => "?").join(", ");
  const [rows] = await pool.query<ColumnRow[]>(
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

function relatedTables(
  row: TableRow,
  tablesById: Map<number, TableRow>,
): EmbeddingRelatedTable[] {
  const seen = new Set<number>();
  const related: EmbeddingRelatedTable[] = [];
  for (const relation of parseTableRelations(row.table_relations)) {
    if (seen.has(relation.table_id)) {
      continue;
    }
    seen.add(relation.table_id);
    const relatedRow = tablesById.get(relation.table_id);
    if (!relatedRow) {
      continue;
    }
    related.push({
      id: Number(relatedRow.id),
      name: relatedRow.name,
      description: relatedRow.description,
    });
  }
  return related;
}

async function getExtractor(modelId: string): Promise<FeatureExtractionPipeline> {
  if (loadedExtractor && loadedModelId === modelId) {
    return loadedExtractor;
  }
  if (loadedExtractor && loadedModelId !== modelId) {
    throw new Error(
      `Embedding model ${loadedModelId} is already loaded. Restart the server to use ${modelId}.`,
    );
  }

  loadedModelId = modelId;
  loadedExtractor = loadExtractor(modelId).catch((error: unknown) => {
    loadedExtractor = null;
    loadedModelId = null;
    throw error;
  });
  return loadedExtractor;
}

async function loadExtractor(modelId: string): Promise<FeatureExtractionPipeline> {
  mkdirSync(cacheDir, { recursive: true });
  console.log(`Loading embedding model ${modelId}`);
  const transformers = await import("@huggingface/transformers");
  transformers.env.cacheDir = cacheDir;
  transformers.env.allowLocalModels = true;
  transformers.env.allowRemoteModels = true;
  const extractor = await transformers.pipeline("feature-extraction", modelId, {
    dtype: "q8",
    device: "cpu",
  });
  console.log(`Embedding model loaded: ${modelId}`);
  return extractor;
}

export async function embedQuery(text: string): Promise<number[]> {
  const query = text.trim();
  if (query === "") {
    throw new Error("Cannot embed an empty query");
  }
  const config = loadEmbeddingConfig();
  const extractor = await getExtractor(config.model);
  const embedded = await embedDocument(extractor, query, config.dimensions, QUERY_PREFIX);
  return embedded.values;
}

async function embedDocument(
  extractor: FeatureExtractionPipeline,
  document: string,
  dimensions: number,
  prefix = PASSAGE_PREFIX,
): Promise<{ values: number[]; chunks: number }> {
  const chunks = chunkDocument(extractor, document, prefix);
  const vectors: number[][] = [];
  for (const chunk of chunks) {
    vectors.push(await enqueueInference(() => embedChunk(extractor, chunk, dimensions)));
  }
  return {
    values: finalizeEmbedding(averageVectors(vectors), dimensions),
    chunks: chunks.length,
  };
}

function chunkDocument(
  extractor: FeatureExtractionPipeline,
  document: string,
  prefix: string,
): string[] {
  const limit = contextLimit(extractor.tokenizer.model_max_length);
  const pieces = splitToFit(document, (piece) => {
    const tokens = extractor.tokenizer.encode(`${prefix}${piece}`, {
      add_special_tokens: true,
    });
    return tokens.length <= limit;
  });
  if (pieces.length === 0 || pieces.join("") !== document) {
    throw new Error("Embedding chunks dropped semantic document content");
  }
  for (const piece of pieces) {
    const tokens = extractor.tokenizer.encode(`${prefix}${piece}`, {
      add_special_tokens: true,
    });
    if (tokens.length > limit) {
      throw new Error("Embedding chunk exceeds the model context window");
    }
  }
  return pieces.map((piece) => `${prefix}${piece}`);
}

function contextLimit(modelMaxLength: unknown): number {
  const configured =
    typeof modelMaxLength === "number" ? modelMaxLength : Number(modelMaxLength);
  if (!Number.isFinite(configured) || configured <= 0) {
    return MAX_INPUT_TOKENS;
  }
  return Math.min(configured, MAX_INPUT_TOKENS);
}

async function embedChunk(
  extractor: FeatureExtractionPipeline,
  text: string,
  dimensions: number,
): Promise<number[]> {
  const tensor = await extractor(text, { pooling: "mean", normalize: false });
  try {
    return readVector(tensor, dimensions);
  } finally {
    tensor.dispose();
  }
}

function readVector(tensor: Tensor, dimensions: number): number[] {
  const dims = tensor.dims;
  if (dims.length !== 2 || dims[0] !== 1 || dims[1] !== dimensions) {
    throw new Error(`Expected embedding shape 1x${dimensions}, received ${dims.join("x")}`);
  }
  const data = tensor.data as ArrayLike<number>;
  if (data.length !== dimensions) {
    throw new Error(`Expected ${dimensions} embedding values, received ${data.length}`);
  }
  const values: number[] = [];
  for (let index = 0; index < data.length; index += 1) {
    values.push(Number(data[index]));
  }
  return values;
}

function averageVectors(vectors: number[][]): number[] {
  const width = vectors[0]?.length ?? 0;
  if (vectors.length === 0 || width === 0) {
    throw new Error("No embedding vectors to combine");
  }
  const mean = new Array<number>(width).fill(0);
  for (const vector of vectors) {
    if (vector.length !== width) {
      throw new Error("Embedding vectors have different dimensions");
    }
    for (let index = 0; index < width; index += 1) {
      const value = vector[index];
      if (!Number.isFinite(value)) {
        throw new Error("Embedding contains a non-finite value");
      }
      mean[index] += value;
    }
  }
  for (let index = 0; index < width; index += 1) {
    mean[index] /= vectors.length;
  }
  return mean;
}

function finalizeEmbedding(vector: number[], dimensions: number): number[] {
  if (vector.length !== dimensions) {
    throw new Error(`Expected ${dimensions} embedding dimensions, received ${vector.length}`);
  }
  const normalized = normalizeVector(vector);
  for (const value of normalized) {
    if (!Number.isFinite(value)) {
      throw new Error("Embedding contains a non-finite value");
    }
  }
  return normalized;
}

function normalizeVector(vector: number[]): number[] {
  let sumSquares = 0;
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      throw new Error("Embedding contains a non-finite value");
    }
    sumSquares += value * value;
  }
  const norm = Math.sqrt(sumSquares);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new Error("Embedding norm is invalid");
  }
  return vector.map((value) => value / norm);
}

function enqueueInference<T>(task: () => Promise<T>): Promise<T> {
  const run = inferenceTail.then(task, task);
  inferenceTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function persistEmbedding(
  tableId: number,
  embedding: number[],
  model: string,
  documentHash: string,
): Promise<void> {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMENSIONS} embedding dimensions, received ${embedding.length}`,
    );
  }
  if (embedding.some((value) => !Number.isFinite(value))) {
    throw new Error("Embedding contains a non-finite value");
  }
  if (model.length > EMBEDDING_MODEL_MAX_LENGTH) {
    throw new Error("Embedding model id exceeds the stored column length");
  }
  if (!/^[a-f0-9]{64}$/.test(documentHash)) {
    throw new Error("Embedding hash is invalid");
  }

  const [result] = await getDictPool().query<ResultSetHeader>(
    `UPDATE \`tables\`
     SET embedding = CAST(? AS JSON),
         embedding_model = ?,
         embedding_hash = ?
     WHERE id = ?`,
    [JSON.stringify(embedding), model, documentHash, tableId],
  );
  if (result.affectedRows !== 1) {
    throw new Error(`Table ${tableId} was not updated`);
  }
}

function unchangedSummary(plan: EmbeddingPlan): EmbeddingRunSummary {
  return {
    databaseId: plan.databaseId,
    analyzed: plan.tables.length,
    generated: 0,
    skipped: plan.tables.length,
    failed: 0,
  };
}

function logIdle(plan: EmbeddingPlan, summary: EmbeddingRunSummary): void {
  logOmitted(plan.omitted);
  if (summary.skipped > 0) {
    console.log(`Embedding generation skipped ${summary.skipped} unchanged tables.`);
  }
  console.log("Embedding generation completed.");
  logSummary(summary);
}

function logOmitted(omitted: number): void {
  if (omitted > 0) {
    const noun = omitted === 1 ? "table" : "tables";
    console.log(`Embedding generation omitted ${omitted} ${noun} without a description.`);
  }
}

function tableCountLine(prefix: string, count: number): string {
  return `${prefix} — ${count} ${count === 1 ? "table" : "tables"}`;
}

function logSummary(summary: EmbeddingRunSummary): void {
  console.log(JSON.stringify(summary, null, 2));
}

function blankToNull(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}
