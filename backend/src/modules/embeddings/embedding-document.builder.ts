import { createHash } from "node:crypto";

export type EmbeddingColumn = {
  name: string;
  ordinalPosition: number;
  description: string | null;
};

export type EmbeddingRelatedTable = {
  id: number;
  name: string;
  description: string | null;
};

export type EmbeddingDocumentInput = {
  databaseName: string;
  tableName: string;
  description: string;
  columns: EmbeddingColumn[];
  relatedTables: EmbeddingRelatedTable[];
};

export function buildEmbeddingDocument(input: EmbeddingDocumentInput): string {
  const description = blankToNull(input.description);
  if (description === null) {
    throw new Error("Cannot build an embedding document without a table description");
  }

  const columns = describedColumns(input.columns).map(
    (column) => `- ${column.name}: ${column.description}`,
  );
  const related = describedRelatedTables(input.relatedTables).map(
    (table) => `- ${table.name}: ${table.description}`,
  );

  return [
    `Database: ${input.databaseName}`,
    `Table: ${input.tableName}`,
    "",
    "Description:",
    description,
    "",
    "Columns:",
    ...columns,
    "",
    "Related tables:",
    ...related,
  ].join("\n");
}

export function hashEmbeddingDocument(document: string): string {
  return createHash("sha256").update(document, "utf8").digest("hex");
}

/**
 * Split `text` so every piece satisfies `fits` and joining the pieces restores `text`.
 * A non-monotonic `fits` still cannot drop or emit an oversized piece.
 */
export function splitToFit(text: string, fits: (piece: string) => boolean): string[] {
  if (text.length === 0) {
    return [];
  }
  if (fits(text)) {
    return [text];
  }

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let best = start;
    let low = start + 1;
    let high = text.length;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      if (fits(text.slice(start, mid))) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    while (best < text.length && fits(text.slice(start, best + 1))) {
      best += 1;
    }
    while (best > start && !fits(text.slice(start, best))) {
      best -= 1;
    }
    if (best <= start) {
      throw new Error("Embedding input exceeds the model context window");
    }
    chunks.push(text.slice(start, best));
    start = best;
  }
  return chunks;
}

function describedColumns(
  columns: EmbeddingColumn[],
): Array<{ name: string; ordinalPosition: number; description: string }> {
  const described: Array<{ name: string; ordinalPosition: number; description: string }> = [];
  for (const column of columns) {
    const description = blankToNull(column.description);
    if (description === null) {
      continue;
    }
    described.push({
      name: column.name,
      ordinalPosition: column.ordinalPosition,
      description,
    });
  }
  described.sort(
    (left, right) =>
      left.ordinalPosition - right.ordinalPosition || compareText(left.name, right.name),
  );
  return described;
}

function describedRelatedTables(
  tables: EmbeddingRelatedTable[],
): Array<{ id: number; name: string; description: string }> {
  const unique = new Map<number, EmbeddingRelatedTable>();
  for (const table of tables) {
    if (!unique.has(table.id)) {
      unique.set(table.id, table);
    }
  }

  const described: Array<{ id: number; name: string; description: string }> = [];
  for (const table of unique.values()) {
    const description = blankToNull(table.description);
    if (description === null) {
      continue;
    }
    described.push({ id: table.id, name: table.name, description });
  }
  described.sort(
    (left, right) => compareText(left.name, right.name) || left.id - right.id,
  );
  return described;
}

function blankToNull(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}
