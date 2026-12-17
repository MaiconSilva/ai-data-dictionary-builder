import type { ChatMessage } from "../ai/ai.types.js";
import { countDescriptionWords } from "./table-description.prompt.js";

const SYSTEM_PROMPT = `You are a business analyst creating a data dictionary
for non-technical business employees.

Generate descriptions exclusively for the requested
columns using the provided table and relationship context.

Rules:
- Explain what each column represents to the business.
- Use simple, natural language.
- Focus on meaning rather than technical implementation.
- Do not mention data types, foreign keys or indexes.
- Do not invent business rules or possible field values.
- Do not speculate about ambiguous columns.
- If the meaning cannot be determined, return null.
- Limit each description to 25 words.
- Write in English.
- Return only a valid JSON array containing column
  names and their respective descriptions.`;

export const MAX_COLUMN_DESCRIPTION_WORDS = 25;
export const COLUMN_DESCRIPTION_BATCH_SIZE = 5;

const TEXT_LIMIT_BYTES = 65_535;
const INVALID_RESPONSE = "DeepSeek returned an invalid column description response";
const COLUMN_MISMATCH = "DeepSeek column names do not match the requested batch";

export type RelatedTableContext = {
  name: string;
  ddl: string;
  description: string | null;
};

export type ExistingColumnDescription = {
  name: string;
  description: string;
};

export type ColumnDescriptionContext = {
  tableName: string;
  ddl: string;
  description: string | null;
  relatedTables: RelatedTableContext[];
  existingColumns: ExistingColumnDescription[];
  targetColumns: string[];
};

export type GeneratedColumnDescription = {
  column: string;
  description: string | null;
};

export function buildColumnDescriptionMessages(
  context: ColumnDescriptionContext,
): ChatMessage[] {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(context) },
  ];
}

export function validateColumnDescriptions(
  raw: string,
  expectedColumns: readonly string[],
): GeneratedColumnDescription[] {
  const items = parseItems(raw);
  if (items.length !== expectedColumns.length) {
    throw new Error(COLUMN_MISMATCH);
  }

  const expected = new Set(expectedColumns);
  const descriptions = new Map<string, string | null>();

  for (const item of items) {
    const column = readColumnName(item);
    if (!expected.has(column) || descriptions.has(column)) {
      throw new Error(COLUMN_MISMATCH);
    }
    descriptions.set(column, readDescription(column, readDescriptionValue(item)));
  }

  return expectedColumns.map((column) => ({
    column,
    description: descriptions.get(column) ?? null,
  }));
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

function readColumnName(item: unknown): string {
  const record = readRecord(item);
  if (typeof record.column !== "string") {
    throw new Error(COLUMN_MISMATCH);
  }
  return record.column;
}

function readDescriptionValue(item: unknown): unknown {
  const record = readRecord(item);
  if (!Object.prototype.hasOwnProperty.call(record, "description")) {
    throw new Error(INVALID_RESPONSE);
  }
  return record.description;
}

function readRecord(item: unknown): { column?: unknown; description?: unknown } {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(INVALID_RESPONSE);
  }
  return item as { column?: unknown; description?: unknown };
}

function readDescription(column: string, value: unknown): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(INVALID_RESPONSE);
  }

  const text = value.trim();
  if (text === "") {
    return null;
  }
  if (Buffer.byteLength(text, "utf8") > TEXT_LIMIT_BYTES) {
    throw new Error(`DeepSeek description for ${column} exceeds the storage limit`);
  }

  const wordCount = countDescriptionWords(text);
  if (wordCount > MAX_COLUMN_DESCRIPTION_WORDS) {
    throw new Error(
      `DeepSeek description for ${column} has ${wordCount} words, which exceeds the ${MAX_COLUMN_DESCRIPTION_WORDS} word limit`,
    );
  }
  return text;
}

function buildUserPrompt(context: ColumnDescriptionContext): string {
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

  const existingColumns =
    context.existingColumns.length === 0
      ? "None."
      : context.existingColumns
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
    "Existing column descriptions:",
    existingColumns,
    "",
    "Columns to describe:",
    context.targetColumns.join("\n"),
    "",
    'Return a JSON array with one object per column above. Use "column" for the column name and "description" for a string or null.',
  ].join("\n");
}

function formatDescription(description: string | null): string {
  return description === null || description.trim() === "" ? "None." : description.trim();
}
