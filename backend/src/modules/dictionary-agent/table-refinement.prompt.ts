import type { ChatMessage } from "../ai/ai.types.js";
import {
  countDescriptionWords,
  MAX_DESCRIPTION_WORDS,
  MIN_DESCRIPTION_WORDS,
  type DescriptionRelationship,
} from "./table-description.prompt.js";

const SYSTEM_PROMPT = `You are a business analyst reviewing an existing
data dictionary.

Evaluate the current table description using the
provided schema and accumulated business knowledge.

Refine the description only when there is a meaningful
improvement in accuracy, completeness or consistency.

Rules:
- Use non-technical business language.
- Focus on business purpose.
- Do not invent information.
- Do not rewrite merely to change wording.
- Limit descriptions to 20–40 words.
- Return a structured JSON response.`;

const TEXT_LIMIT_BYTES = 65_535;
const INVALID_RESPONSE = "DeepSeek returned an invalid table refinement response";
const MARKDOWN_FENCE = /```/;
const MARKDOWN_HEADING = /^#{1,6}\s/m;
const MARKDOWN_LIST = /^\s*(?:[-*+]|\d+[.)])\s+\S/m;

export type RefinementAction = "keep" | "update" | "needs_clarification";

export type TableRefinementColumn = {
  name: string;
  description: string | null;
};

export type TableRefinementRelatedTable = {
  name: string;
  ddl: string;
  description: string | null;
};

export type TableRefinementContext = {
  tableName: string;
  ddl: string;
  description: string;
  columns: TableRefinementColumn[];
  relationships: DescriptionRelationship[];
  relatedTables: TableRefinementRelatedTable[];
};

export type TableRefinementDecision = {
  action: RefinementAction;
  description: string | null;
};

export function buildTableRefinementMessages(
  context: TableRefinementContext,
): ChatMessage[] {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(context) },
  ];
}

export function validateTableRefinement(raw: string): TableRefinementDecision {
  const record = readRecord(parseJson(raw));
  const action = readAction(record.action);
  if (action !== "update") {
    return { action, description: readNote(record.description) };
  }
  return { action, description: readUpdatedDescription(record.description) };
}

function buildUserPrompt(context: TableRefinementContext): string {
  const columns =
    context.columns.length === 0
      ? "None."
      : context.columns
          .map((column) => `${column.name}: ${formatDescription(column.description)}`)
          .join("\n");

  const relationships =
    context.relationships.length === 0
      ? "None."
      : context.relationships
          .map((relation) => formatRelationship(context.tableName, relation))
          .join("\n");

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

  return [
    `Target table: ${context.tableName}`,
    "",
    "Current table description:",
    context.description,
    "",
    "Target table DDL:",
    context.ddl,
    "",
    "Columns:",
    columns,
    "",
    "Foreign-key relationships:",
    relationships,
    "",
    "Directly related tables:",
    relatedTables,
    "",
    'Return a JSON object with "action" set to "keep", "update", or "needs_clarification".',
    'When action is "update", include "description" with the refined English text.',
    'When action is "keep" or "needs_clarification", omit "description".',
  ].join("\n");
}

function formatRelationship(
  tableName: string,
  relation: DescriptionRelationship,
): string {
  if (relation.direction === "outgoing") {
    return `outgoing ${relation.constraintName}: ${tableName}.${relation.columnName} references ${relation.relatedTableName}.${relation.relatedColumnName}`;
  }
  return `incoming ${relation.constraintName}: ${relation.relatedTableName}.${relation.relatedColumnName} references ${tableName}.${relation.columnName}`;
}

function formatDescription(description: string | null): string {
  return description === null || description.trim() === "" ? "None." : description.trim();
}

function parseJson(raw: string): unknown {
  let text = raw.replace(/^\uFEFF/, "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) {
    text = fenced[1].trim();
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(INVALID_RESPONSE);
  }
}

function readRecord(value: unknown): { action?: unknown; description?: unknown } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(INVALID_RESPONSE);
  }
  return value as { action?: unknown; description?: unknown };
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

function readUpdatedDescription(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error(INVALID_RESPONSE);
  }

  const text = value.trim();
  if (!text) {
    throw new Error(INVALID_RESPONSE);
  }
  if (Buffer.byteLength(text, "utf8") > TEXT_LIMIT_BYTES) {
    throw new Error("DeepSeek description exceeds the storage limit");
  }
  if (MARKDOWN_FENCE.test(text) || MARKDOWN_HEADING.test(text) || MARKDOWN_LIST.test(text)) {
    const preview = text.slice(0, 160).replace(/\s+/g, " ");
    throw new Error(`DeepSeek returned Markdown instead of plain text: ${preview}`);
  }

  const wordCount = countDescriptionWords(text);
  if (wordCount > MAX_DESCRIPTION_WORDS) {
    throw new Error(
      `DeepSeek description has ${wordCount} words, which exceeds the ${MAX_DESCRIPTION_WORDS} word limit`,
    );
  }
  if (wordCount < MIN_DESCRIPTION_WORDS) {
    throw new Error(
      `DeepSeek description has ${wordCount} words, which is below the ${MIN_DESCRIPTION_WORDS} word minimum`,
    );
  }
  return text;
}
