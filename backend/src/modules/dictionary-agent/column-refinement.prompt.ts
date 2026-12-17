import type { ChatMessage } from "../ai/ai.types.js";
import {
  MAX_COLUMN_DESCRIPTION_WORDS,
  type ExistingColumnDescription,
  type RelatedTableContext,
} from "./column-description.prompt.js";
import { countDescriptionWords } from "./table-description.prompt.js";
import type { RefinementAction } from "./table-refinement.prompt.js";

const SYSTEM_PROMPT = `You are a business analyst reviewing existing column
descriptions in a data dictionary.

Evaluate the requested descriptions using the
provided table, relationship and column context.

Rules:
- Improve accuracy and semantic consistency.
- Use simple business language.
- Avoid unsupported assumptions.
- Preserve descriptions that are already accurate.
- Do not rewrite merely to change wording.
- Limit each description to 25 words.
- Return a structured JSON array.`;

const TEXT_LIMIT_BYTES = 65_535;
const INVALID_RESPONSE = "DeepSeek returned an invalid column refinement response";
const COLUMN_MISMATCH = "DeepSeek column names do not match the requested batch";
const MARKDOWN_FENCE = /```/;
const MARKDOWN_HEADING = /^#{1,6}\s/m;
const MARKDOWN_LIST = /^\s*(?:[-*+]|\d+[.)])\s+\S/m;

export type ColumnRefinementContext = {
  tableName: string;
  ddl: string;
  description: string | null;
  relatedTables: RelatedTableContext[];
  columns: ExistingColumnDescription[];
  targets: ExistingColumnDescription[];
};

export type ColumnRefinementDecision = {
  column: string;
  action: RefinementAction;
  description: string | null;
};

export function buildColumnRefinementMessages(
  context: ColumnRefinementContext,
): ChatMessage[] {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(context) },
  ];
}

export function validateColumnRefinement(
  raw: string,
  expectedColumns: readonly string[],
): ColumnRefinementDecision[] {
  const items = parseItems(raw);
  if (items.length !== expectedColumns.length) {
    throw new Error(COLUMN_MISMATCH);
  }

  const expected = new Set(expectedColumns);
  const decisions = new Map<string, ColumnRefinementDecision>();

  for (const item of items) {
    const record = readRecord(item);
    const column = readColumnName(record);
    if (!expected.has(column) || decisions.has(column)) {
      throw new Error(COLUMN_MISMATCH);
    }
    decisions.set(column, readDecision(column, record));
  }

  return expectedColumns.map((column) => {
    const decision = decisions.get(column);
    if (!decision) {
      throw new Error(COLUMN_MISMATCH);
    }
    return decision;
  });
}

function buildUserPrompt(context: ColumnRefinementContext): string {
  const relatedTables =
    context.relatedTables.length === 0
      ? "None."
      : context.relatedTables
          .map((table) =>
            [
              `Table: ${table.name}`,
              "Business description:",
              formatDescription(table.description),
              "DDL:",
              table.ddl,
            ].join("\n"),
          )
          .join("\n\n");

  const columns =
    context.columns.length === 0
      ? "None."
      : context.columns
          .map((column) => `${column.name}: ${column.description}`)
          .join("\n");

  const targets = context.targets
    .map((column) => `${column.name}: ${column.description}`)
    .join("\n");

  return [
    `Target table: ${context.tableName}`,
    "",
    "Target table DDL:",
    context.ddl,
    "",
    "Target table business description:",
    formatDescription(context.description),
    "",
    "Directly related tables:",
    relatedTables,
    "",
    "Column descriptions:",
    columns,
    "",
    "Columns to review:",
    targets,
    "",
    'Return a JSON array with one object per column listed under "Columns to review".',
    'Each object uses "column" for the column name and "action" set to "keep", "update", or "needs_clarification".',
    'When action is "update", include "description" with the refined English text of at most 25 words.',
    'When action is "keep" or "needs_clarification", omit "description".',
  ].join("\n");
}

function formatDescription(description: string | null): string {
  return description === null || description.trim() === "" ? "None." : description.trim();
}

function parseItems(raw: string): unknown[] {
  let text = raw.replace(/^\uFEFF/, "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) {
    text = fenced[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(INVALID_RESPONSE);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(INVALID_RESPONSE);
  }
  return parsed;
}

function readRecord(item: unknown): {
  column?: unknown;
  action?: unknown;
  description?: unknown;
} {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(INVALID_RESPONSE);
  }
  return item as { column?: unknown; action?: unknown; description?: unknown };
}

function readColumnName(record: { column?: unknown }): string {
  if (typeof record.column !== "string" || record.column.trim() === "") {
    throw new Error(COLUMN_MISMATCH);
  }
  return record.column;
}

function readDecision(
  column: string,
  record: { action?: unknown; description?: unknown },
): ColumnRefinementDecision {
  const action = readAction(record.action);
  if (action !== "update") {
    return { column, action, description: readNote(record.description) };
  }
  return { column, action, description: readUpdatedDescription(column, record.description) };
}

function readAction(value: unknown): RefinementAction {
  if (value === "keep" || value === "update" || value === "needs_clarification") {
    return value;
  }
  throw new Error(INVALID_RESPONSE);
}

function readNote(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(INVALID_RESPONSE);
  }
  const text = value.trim();
  return text === "" ? null : text;
}

function readUpdatedDescription(column: string, value: unknown): string {
  if (typeof value !== "string") {
    throw new Error(INVALID_RESPONSE);
  }

  const text = value.trim();
  if (!text) {
    throw new Error(INVALID_RESPONSE);
  }
  if (Buffer.byteLength(text, "utf8") > TEXT_LIMIT_BYTES) {
    throw new Error(`DeepSeek description for ${column} exceeds the storage limit`);
  }
  if (MARKDOWN_FENCE.test(text) || MARKDOWN_HEADING.test(text) || MARKDOWN_LIST.test(text)) {
    throw new Error(`DeepSeek description for ${column} must be plain text`);
  }

  const wordCount = countDescriptionWords(text);
  if (wordCount > MAX_COLUMN_DESCRIPTION_WORDS) {
    throw new Error(
      `DeepSeek description for ${column} has ${wordCount} words, which exceeds the ${MAX_COLUMN_DESCRIPTION_WORDS} word limit`,
    );
  }
  return text;
}
