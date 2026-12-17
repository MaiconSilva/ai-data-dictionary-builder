import type { ChatMessage } from "../ai/ai.types.js";

const SYSTEM_PROMPT = `You are a business analyst creating a data dictionary
for non-technical business employees.

Describe the target table by answering:
- What business information does it represent?
- What is its purpose?
- How does it relate to other business entities?

Rules:
- Use simple, natural business language.
- Focus on purpose rather than individual fields.
- Do not enumerate attributes.
- Do not mention database implementation details.
- Do not assume business processes or responsibilities.
- Do not speculate about ambiguous fields.
- Include only information supported by the provided DDL.
- Write between 20 and 40 words in English.
- Return only the description.

Example:

Bad:
Stores customer names, emails, phone numbers,
identifiers and creation dates.

Good:
Maintains customer registration and contact
information, linking customers to their reports.`;

export const MIN_DESCRIPTION_WORDS = 20;
export const MAX_DESCRIPTION_WORDS = 40;

export class DescriptionTooLongError extends Error {
  readonly wordCount: number;

  constructor(wordCount: number) {
    super(
      `DeepSeek description has ${wordCount} words, which exceeds the ${MAX_DESCRIPTION_WORDS} word limit`,
    );
    this.name = "DescriptionTooLongError";
    this.wordCount = wordCount;
  }
}

export type DescriptionRelationship = {
  direction: "outgoing" | "incoming";
  constraintName: string;
  columnName: string;
  relatedTableName: string;
  relatedColumnName: string;
};

export type DescriptionRelationInput = DescriptionRelationship & {
  relatedTableId: number;
  relatedTableDdl: string;
};

export type TableDescriptionContext = {
  tableName: string;
  ddl: string;
  relationships: DescriptionRelationship[];
  relatedTables: Array<{
    name: string;
    ddl: string;
  }>;
};

const MARKDOWN_FENCE = /```/;
const MARKDOWN_HEADING = /^#{1,6}\s/m;
const MARKDOWN_LIST = /^\s*(?:[-*+]|\d+[.)])\s+\S/m;
const TEXT_LIMIT_BYTES = 65_535;

export function buildDescriptionContext(
  tableName: string,
  ddl: string,
  relations: DescriptionRelationInput[],
): TableDescriptionContext {
  const relatedTables: Array<{ name: string; ddl: string }> = [];
  const seen = new Set<number>();

  const relationships = relations.map((relation) => {
    if (!seen.has(relation.relatedTableId)) {
      seen.add(relation.relatedTableId);
      relatedTables.push({
        name: relation.relatedTableName,
        ddl: relation.relatedTableDdl,
      });
    }

    return {
      direction: relation.direction,
      constraintName: relation.constraintName,
      columnName: relation.columnName,
      relatedTableName: relation.relatedTableName,
      relatedColumnName: relation.relatedColumnName,
    };
  });

  return {
    tableName,
    ddl,
    relationships,
    relatedTables,
  };
}

export function buildTableDescriptionMessages(
  context: TableDescriptionContext,
): ChatMessage[] {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(context) },
  ];
}

export function validateTableDescription(raw: string): string {
  let text = raw.replace(/^\uFEFF/, "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    text = text.slice(1, -1).trim();
  }

  if (!text) {
    throw new Error("DeepSeek returned an empty description");
  }
  if (Buffer.byteLength(text, "utf8") > TEXT_LIMIT_BYTES) {
    throw new Error("DeepSeek description exceeds the storage limit");
  }
  if (
    MARKDOWN_FENCE.test(text) ||
    MARKDOWN_HEADING.test(text) ||
    MARKDOWN_LIST.test(text)
  ) {
    const preview = text.slice(0, 160).replace(/\s+/g, " ");
    throw new Error(`DeepSeek returned Markdown instead of plain text: ${preview}`);
  }

  const wordCount = countDescriptionWords(text);
  if (wordCount > MAX_DESCRIPTION_WORDS) {
    throw new DescriptionTooLongError(wordCount);
  }
  if (wordCount < MIN_DESCRIPTION_WORDS) {
    throw new Error(
      `DeepSeek description has ${wordCount} words, which is below the ${MIN_DESCRIPTION_WORDS} word minimum`,
    );
  }
  return text;
}

export function countDescriptionWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

function buildUserPrompt(context: TableDescriptionContext): string {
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
          .map((table) => `Table: ${table.name}\nDDL:\n${table.ddl}`)
          .join("\n\n");

  return [
    `Target table: ${context.tableName}`,
    "",
    "Target table DDL:",
    context.ddl,
    "",
    "Foreign-key relationships:",
    relationships,
    "",
    "Directly related tables:",
    relatedTables,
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
