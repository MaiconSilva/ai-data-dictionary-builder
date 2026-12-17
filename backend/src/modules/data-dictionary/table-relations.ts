export type StoredTableRelation = {
  table_id: number;
  direction: "outgoing" | "incoming";
  constraint_name: string;
  column_name: string;
  related_column_name: string;
};

export function parseTableRelations(value: unknown): StoredTableRelation[] {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) {
    return [];
  }

  return parsed.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const row = item as Partial<StoredTableRelation>;
    if (
      typeof row.table_id !== "number" ||
      (row.direction !== "outgoing" && row.direction !== "incoming") ||
      typeof row.constraint_name !== "string" ||
      typeof row.column_name !== "string" ||
      typeof row.related_column_name !== "string"
    ) {
      return [];
    }
    return [row as StoredTableRelation];
  });
}
