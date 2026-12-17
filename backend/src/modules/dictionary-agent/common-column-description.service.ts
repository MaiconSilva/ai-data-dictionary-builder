import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDictPool } from "../database/pools.js";

export type CommonColumnDescriptionResult =
  | { status: "not_found" }
  | {
      status: "completed";
      databaseId: number;
      analyzed: number;
      updated: number;
      skipped: number;
    };

type RuleRow = RowDataPacket & {
  name: string;
  pattern: string;
  data_type_pattern: string | null;
  description: string;
};

type ColumnRow = RowDataPacket & {
  id: number;
  name: string;
  ddl: string;
};

type UndefinedColumn = {
  id: number;
  name: string;
  ddl: string;
};

export type DescriptionSource = "rule" | "ai" | "human";

export type CompiledCommonColumnRule = {
  namePattern: RegExp;
  dataTypePattern: RegExp | null;
  description: string;
};

const TYPE_NAME = /^([A-Za-z][A-Za-z0-9]*)/;

export async function generateCommonColumnDescriptions(
  databaseId: number,
): Promise<CommonColumnDescriptionResult> {
  const pool = getDictPool();
  if (!(await databaseExists(pool, databaseId))) {
    return { status: "not_found" };
  }

  const rules = compileRules(await loadRules(pool));
  const columns = await loadUndefinedColumns(pool, databaseId);
  const typesByDdl = new Map<string, Map<string, string>>();

  let updated = 0;
  for (const column of columns) {
    const baseType = baseTypeFor(typesByDdl, column.ddl, column.name);
    const description = selectDescription(rules, column.name, baseType);
    if (description === null) {
      continue;
    }
    const saved = await persistDescription(pool, column.id, description);
    if (saved) {
      updated += 1;
    }
  }

  const analyzed = columns.length;
  const skipped = analyzed - updated;
  console.log(
    `Common column descriptions completed. analyzed=${analyzed} updated=${updated} skipped=${skipped}`,
  );

  return {
    status: "completed",
    databaseId,
    analyzed,
    updated,
    skipped,
  };
}

export function extractBaseDataType(ddl: string, columnName: string): string | null {
  return lookupBaseType(indexColumnTypes(ddl), columnName);
}

export function selectDescription(
  rules: CompiledCommonColumnRule[],
  columnName: string,
  baseType: string | null,
): string | null {
  let description: string | null = null;
  for (const rule of rules) {
    if (!ruleMatches(rule, columnName, baseType)) {
      continue;
    }
    if (description !== null) {
      return null;
    }
    description = rule.description;
  }
  return description;
}

export function inferDescriptionSource(
  rules: CompiledCommonColumnRule[],
  columnName: string,
  baseType: string | null,
  description: string | null,
): "rule" | "ai" | null {
  const text = normalizeDescription(description);
  if (text === null) {
    return null;
  }

  const applicable = rules.filter((rule) => ruleMatches(rule, columnName, baseType));
  if (applicable.length > 1) {
    return sameText(applicable, text) ? null : "ai";
  }
  if (applicable.length === 1) {
    return normalizeDescription(applicable[0].description) === text ? "rule" : "ai";
  }

  const copiedRuleText = rules.some(
    (rule) => rule.namePattern.test(columnName) && normalizeDescription(rule.description) === text,
  );
  return copiedRuleText ? null : "ai";
}

export async function backfillColumnDescriptionSources(databaseId: number): Promise<void> {
  const pool = getDictPool();
  const rules = compileRules(await loadRules(pool));
  const columns = await loadUnsourcedColumns(pool, databaseId);
  const typesByDdl = new Map<string, Map<string, string>>();

  let rule = 0;
  let ai = 0;
  let unchanged = 0;
  for (const column of columns) {
    const source = inferDescriptionSource(
      rules,
      column.name,
      baseTypeFor(typesByDdl, column.ddl, column.name),
      column.description,
    );
    if (source === null) {
      unchanged += 1;
      continue;
    }
    const saved = await persistSource(pool, column.id, source);
    if (!saved) {
      unchanged += 1;
      continue;
    }
    if (source === "rule") {
      rule += 1;
    } else {
      ai += 1;
    }
  }

  console.log(
    `Description provenance backfill completed. rule=${rule} ai=${ai} unchanged=${unchanged}`,
  );
}

async function databaseExists(pool: Pool, databaseId: number): Promise<boolean> {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  return rows.length > 0;
}

async function loadRules(pool: Pool): Promise<RuleRow[]> {
  const [rows] = await pool.query<RuleRow[]>(
    `SELECT name, pattern, data_type_pattern, description
     FROM common_columns
     ORDER BY id`,
  );
  return rows;
}

async function loadUndefinedColumns(
  pool: Pool,
  databaseId: number,
): Promise<UndefinedColumn[]> {
  const [rows] = await pool.query<ColumnRow[]>(
    `SELECT c.id, c.name, t.ddl
     FROM table_columns c
     INNER JOIN \`tables\` t ON t.id = c.table_id
     WHERE t.database_id = ?
       AND (c.description IS NULL OR TRIM(c.description) = '')
     ORDER BY t.id, c.ordinal_position`,
    [databaseId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    ddl: row.ddl,
  }));
}

async function persistDescription(
  pool: Pool,
  columnId: number,
  description: string,
): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE table_columns
     SET description = ?, description_source = 'rule'
     WHERE id = ?
       AND (description IS NULL OR TRIM(description) = '')`,
    [description, columnId],
  );
  return result.affectedRows === 1;
}

type UnsourcedColumn = UndefinedColumn & {
  description: string | null;
};

async function loadUnsourcedColumns(
  pool: Pool,
  databaseId: number,
): Promise<UnsourcedColumn[]> {
  const [rows] = await pool.query<Array<ColumnRow & { description: string | null }>>(
    `SELECT c.id, c.name, c.description, t.ddl
     FROM table_columns c
     INNER JOIN \`tables\` t ON t.id = c.table_id
     WHERE t.database_id = ?
       AND c.description_source IS NULL
     ORDER BY t.id, c.ordinal_position`,
    [databaseId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    ddl: row.ddl,
    description: row.description,
  }));
}

async function persistSource(
  pool: Pool,
  columnId: number,
  source: "rule" | "ai",
): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    `UPDATE table_columns
     SET description_source = ?
     WHERE id = ?
       AND description_source IS NULL`,
    [source, columnId],
  );
  return result.affectedRows === 1;
}

function sameText(rules: CompiledCommonColumnRule[], text: string): boolean {
  return rules.some((rule) => normalizeDescription(rule.description) === text);
}

function normalizeDescription(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function compileRules(rows: RuleRow[]): CompiledCommonColumnRule[] {
  return rows.map((row) => ({
    namePattern: compilePattern(row.pattern, row.name, "pattern"),
    dataTypePattern: compileOptionalPattern(
      row.data_type_pattern,
      row.name,
      "data_type_pattern",
    ),
    description: row.description,
  }));
}

function compileOptionalPattern(
  source: string | null,
  ruleName: string,
  field: string,
): RegExp | null {
  if (source === null || source.trim() === "") {
    return null;
  }
  return compilePattern(source, ruleName, field);
}

function compilePattern(source: string, ruleName: string, field: string): RegExp {
  const pattern = source.trim();
  if (pattern === "") {
    throw new Error(`common_columns rule "${ruleName}" has an empty ${field}`);
  }
  try {
    return new RegExp(pattern, "i");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid regular expression";
    throw new Error(
      `common_columns rule "${ruleName}" has an invalid ${field}: ${message}`,
    );
  }
}

function ruleMatches(
  rule: CompiledCommonColumnRule,
  columnName: string,
  baseType: string | null,
): boolean {
  if (!rule.namePattern.test(columnName)) {
    return false;
  }
  if (rule.dataTypePattern === null) {
    return true;
  }
  if (baseType === null) {
    return false;
  }
  return rule.dataTypePattern.test(baseType);
}

function baseTypeFor(
  cache: Map<string, Map<string, string>>,
  ddl: string,
  columnName: string,
): string | null {
  let types = cache.get(ddl);
  if (!types) {
    types = indexColumnTypes(ddl);
    cache.set(ddl, types);
  }
  return lookupBaseType(types, columnName);
}

function lookupBaseType(
  types: Map<string, string>,
  columnName: string,
): string | null {
  const exact = types.get(columnName);
  if (exact !== undefined) {
    return exact;
  }
  const lower = columnName.toLowerCase();
  for (const [name, type] of types) {
    if (name.toLowerCase() === lower) {
      return type;
    }
  }
  return null;
}

function indexColumnTypes(ddl: string): Map<string, string> {
  const types = new Map<string, string>();
  for (const item of splitTopLevelItems(ddl)) {
    const parsed = readQuotedName(item);
    if (!parsed) {
      continue;
    }
    const match = TYPE_NAME.exec(parsed.rest.trimStart());
    if (!match) {
      continue;
    }
    types.set(parsed.name, match[1].toLowerCase());
  }
  return types;
}

function splitTopLevelItems(ddl: string): string[] {
  const start = findColumnListStart(ddl);
  if (start < 0) {
    return [];
  }

  const items: string[] = [];
  let current = "";
  let depth = 1;
  let quote: "`" | "'" | null = null;

  for (let i = start + 1; i < ddl.length; i += 1) {
    const ch = ddl[i];
    if (quote) {
      current += ch;
      if (ch === quote && ddl[i + 1] === quote) {
        current += ddl[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "`" || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        break;
      }
      current += ch;
      continue;
    }
    if (ch === "," && depth === 1) {
      items.push(current);
      current = "";
      continue;
    }
    current += ch;
  }

  if (current.trim() !== "") {
    items.push(current);
  }
  return items;
}

function findColumnListStart(ddl: string): number {
  let quote: "`" | "'" | null = null;
  for (let i = 0; i < ddl.length; i += 1) {
    const ch = ddl[i];
    if (quote) {
      if (ch === quote && ddl[i + 1] === quote) {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "`" || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      return i;
    }
  }
  return -1;
}

function readQuotedName(definition: string): { name: string; rest: string } | null {
  const trimmed = definition.trim();
  if (!trimmed.startsWith("`")) {
    return null;
  }

  let name = "";
  for (let i = 1; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "`") {
      if (trimmed[i + 1] === "`") {
        name += "`";
        i += 1;
        continue;
      }
      return { name, rest: trimmed.slice(i + 1) };
    }
    name += ch;
  }
  return null;
}
