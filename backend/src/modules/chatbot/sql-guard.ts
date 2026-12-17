export type SqlCatalogTable = {
  name: string;
  columns: readonly string[];
};

type Token =
  | { type: "ident"; value: string }
  | { type: "punct"; value: string }
  | { type: "other"; value: string };

type TableUse = {
  name: string;
  alias: string;
  columns: Set<string>;
  opaque: boolean;
};

const DANGEROUS = new Set([
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "create",
  "truncate",
  "grant",
  "revoke",
  "rename",
  "merge",
  "purge",
  "handler",
  "prepare",
  "execute",
  "deallocate",
  "into",
  "outfile",
  "dumpfile",
  "load_file",
  "sleep",
  "benchmark",
  "get_lock",
  "release_lock",
  "sys_exec",
  "sys_eval",
  "updatexml",
  "extractvalue",
]);

const ALIAS_STOP = new Set([
  "where",
  "on",
  "using",
  "join",
  "straight_join",
  "inner",
  "left",
  "right",
  "full",
  "outer",
  "cross",
  "natural",
  "group",
  "order",
  "having",
  "limit",
  "offset",
  "union",
  "except",
  "intersect",
  "window",
  "for",
  "lock",
  "set",
  "select",
  "from",
  "with",
  "lateral",
  "use",
  "force",
  "ignore",
  "index",
  "key",
  "partition",
  "procedure",
  "fetch",
  "rows",
  "only",
]);

const KEYWORDS = new Set([
  ...ALIAS_STOP,
  "and",
  "or",
  "not",
  "xor",
  "as",
  "all",
  "distinct",
  "distinctrow",
  "recursive",
  "case",
  "when",
  "then",
  "else",
  "end",
  "is",
  "null",
  "in",
  "exists",
  "between",
  "like",
  "regexp",
  "rlike",
  "escape",
  "sounds",
  "true",
  "false",
  "unknown",
  "interval",
  "day",
  "days",
  "week",
  "weeks",
  "month",
  "months",
  "quarter",
  "year",
  "years",
  "hour",
  "hours",
  "minute",
  "minutes",
  "second",
  "seconds",
  "microsecond",
  "year_month",
  "day_hour",
  "day_minute",
  "day_second",
  "hour_minute",
  "hour_second",
  "minute_second",
  "over",
  "partition",
  "range",
  "unbounded",
  "preceding",
  "following",
  "current",
  "row",
  "groups",
  "asc",
  "desc",
  "by",
  "share",
  "mode",
  "of",
  "skip",
  "locked",
  "nowait",
  "wait",
  "separator",
  "div",
  "mod",
  "binary",
  "collate",
  "charset",
  "character",
  "national",
  "nchar",
  "varchar",
  "char",
  "text",
  "tinytext",
  "mediumtext",
  "longtext",
  "int",
  "integer",
  "bigint",
  "smallint",
  "tinyint",
  "mediumint",
  "decimal",
  "numeric",
  "float",
  "double",
  "real",
  "date",
  "datetime",
  "timestamp",
  "time",
  "bool",
  "boolean",
  "varbinary",
  "blob",
  "json",
  "enum",
  "signed",
  "unsigned",
  "precision",
  "varying",
  "zerofill",
  "both",
  "leading",
  "trailing",
  "distinct",
  "high_priority",
  "sql_small_result",
  "sql_big_result",
  "sql_buffer_result",
  "straight_join",
]);

export function validateSelectSql(sql: string, tables: readonly SqlCatalogTable[]): string[] {
  const catalog = new Map<string, { name: string; columns: Set<string> }>();
  for (const table of tables) {
    catalog.set(table.name.toLowerCase(), {
      name: table.name,
      columns: new Set(table.columns.map((column) => column.toLowerCase())),
    });
  }

  const stripped = stripCommentsAndStrings(sql);
  const tokens = tokenize(stripped);
  if (tokens.length === 0) {
    throw new Error("SQL is empty");
  }
  assertSingleRead(tokens);

  const uses: TableUse[] = [];
  const consumed = new Set<number>();
  const ctes = new Map<string, string>();
  collectCtes(tokens, uses, consumed, ctes);
  collectTables(tokens, uses, consumed, catalog, ctes);
  if (!uses.some((use) => !use.opaque)) {
    throw new Error("Query does not reference a documented table");
  }

  const aliases = new Map<string, TableUse>();
  for (const use of uses) {
    aliases.set(use.alias.toLowerCase(), use);
    if (!use.opaque) {
      aliases.set(use.name.toLowerCase(), use);
    }
  }

  assertQualifiedColumns(tokens, aliases, consumed);
  assertUnqualifiedIdentifiers(tokens, uses, consumed);
  return referencedNames(uses);
}

function assertSingleRead(tokens: Token[]): void {
  const first = tokens.find((token) => token.type === "ident");
  const keyword = first?.type === "ident" ? first.value.toLowerCase() : "";
  if (keyword !== "select" && keyword !== "with") {
    throw new Error("Only a single SELECT query is allowed");
  }

  const semicolons = tokens.filter((token) => token.type === "punct" && token.value === ";");
  if (semicolons.length > 1) {
    throw new Error("Only a single SELECT query is allowed");
  }
  if (semicolons.length === 1) {
    const last = tokens[tokens.length - 1];
    if (!(last.type === "punct" && last.value === ";")) {
      throw new Error("Only a single SELECT query is allowed");
    }
  }

  for (const token of tokens) {
    if (token.type === "ident" && DANGEROUS.has(token.value.toLowerCase())) {
      throw new Error("Only a single SELECT query is allowed");
    }
  }
}

function collectCtes(
  tokens: Token[],
  uses: TableUse[],
  consumed: Set<number>,
  ctes: Map<string, string>,
): void {
  let index = 0;
  while (index < tokens.length) {
    if (!isIdent(tokens[index], "with")) {
      index += 1;
      continue;
    }
    index += 1;
    if (isIdent(tokens[index], "recursive")) {
      index += 1;
    }
    while (index < tokens.length) {
      if (tokens[index]?.type !== "ident") {
        throw new Error("SQL is missing a table");
      }
      const name = tokens[index].value;
      ctes.set(name.toLowerCase(), name);
      uses.push({
        name,
        alias: name.toLowerCase(),
        columns: new Set(),
        opaque: true,
      });
      markConsumed(consumed, index, index + 1);
      index += 1;
      if (!isIdent(tokens[index], "as")) {
        throw new Error("SQL is missing a table");
      }
      markConsumed(consumed, index, index + 1);
      index += 1;
      if (!(tokens[index]?.type === "punct" && tokens[index].value === "(")) {
        throw new Error("SQL is missing a table");
      }
      const end = matchingParen(tokens, index);
      if (end < 0) {
        throw new Error("SQL has unbalanced parentheses");
      }
      const innerConsumed = new Set<number>();
      collectCtes(tokens.slice(index + 1, end), uses, innerConsumed, ctes);
      for (const local of innerConsumed) {
        consumed.add(index + 1 + local);
      }
      index = end + 1;
      if (tokens[index]?.type === "punct" && tokens[index].value === ",") {
        index += 1;
        continue;
      }
      break;
    }
  }
}

function collectTables(
  tokens: Token[],
  uses: TableUse[],
  consumed: Set<number>,
  catalog: Map<string, { name: string; columns: Set<string> }>,
  ctes: Map<string, string>,
): void {
  let index = 0;
  while (index < tokens.length) {
    if (isFromOrJoin(tokens[index])) {
      const allowComma = isIdent(tokens[index], "from");
      index = consumeTableExpression(
        tokens,
        index + 1,
        uses,
        consumed,
        catalog,
        ctes,
        allowComma,
      );
      continue;
    }
    index += 1;
  }
}

function consumeTableExpression(
  tokens: Token[],
  start: number,
  uses: TableUse[],
  consumed: Set<number>,
  catalog: Map<string, { name: string; columns: Set<string> }>,
  ctes: Map<string, string>,
  allowComma: boolean,
): number {
  let index = start;
  if (isIdent(tokens[index], "lateral")) {
    index += 1;
  }
  index = consumeOneTable(tokens, index, uses, consumed, catalog, ctes);
  if (!allowComma) {
    return index;
  }
  while (tokens[index]?.type === "punct" && tokens[index].value === ",") {
    index = consumeOneTable(tokens, index + 1, uses, consumed, catalog, ctes);
  }
  return index;
}

function consumeOneTable(
  tokens: Token[],
  start: number,
  uses: TableUse[],
  consumed: Set<number>,
  catalog: Map<string, { name: string; columns: Set<string> }>,
  ctes: Map<string, string>,
): number {
  const token = tokens[start];
  if (!token) {
    throw new Error("SQL is missing a table");
  }
  if (token.type === "punct" && token.value === "(") {
    const end = matchingParen(tokens, start);
    if (end < 0) {
      throw new Error("SQL has unbalanced parentheses");
    }
    const innerConsumed = new Set<number>();
    collectTables(tokens.slice(start + 1, end), uses, innerConsumed, catalog, ctes);
    for (const local of innerConsumed) {
      consumed.add(start + 1 + local);
    }
    return consumeAlias(tokens, end + 1, uses, consumed, { opaque: true });
  }

  const qualified = readQualifiedName(tokens, start);
  if (!qualified) {
    throw new Error("SQL is missing a table");
  }
  markConsumed(consumed, start, qualified.next);
  const tableName = qualified.parts[qualified.parts.length - 1];
  const cteName = ctes.get(tableName.toLowerCase());
  if (cteName) {
    const use: TableUse = {
      name: cteName,
      alias: cteName.toLowerCase(),
      columns: new Set(),
      opaque: true,
    };
    uses.push(use);
    return consumeAlias(tokens, qualified.next, uses, consumed, { opaque: false, bindTo: use });
  }
  const entry = catalog.get(tableName.toLowerCase());
  if (!entry) {
    throw new Error(`Unknown table ${tableName}`);
  }
  const use: TableUse = {
    name: entry.name,
    alias: entry.name.toLowerCase(),
    columns: entry.columns,
    opaque: false,
  };
  uses.push(use);
  return consumeAlias(tokens, qualified.next, uses, consumed, { opaque: false, bindTo: use });
}

function consumeAlias(
  tokens: Token[],
  start: number,
  uses: TableUse[],
  consumed: Set<number>,
  mode: { opaque: true } | { opaque: false; bindTo: TableUse },
): number {
  let index = start;
  let alias: string | null = null;
  if (isIdent(tokens[index], "as")) {
    if (tokens[index + 1]?.type !== "ident") {
      throw new Error("SQL is missing a table alias");
    }
    alias = tokens[index + 1].value;
    markConsumed(consumed, index, index + 2);
    index += 2;
  } else if (
    tokens[index]?.type === "ident" &&
    !ALIAS_STOP.has(tokens[index].value.toLowerCase())
  ) {
    alias = tokens[index].value;
    markConsumed(consumed, index, index + 1);
    index += 1;
  }

  if (alias !== null) {
    if (mode.opaque) {
      uses.push({
        name: alias,
        alias: alias.toLowerCase(),
        columns: new Set(),
        opaque: true,
      });
    } else {
      mode.bindTo.alias = alias.toLowerCase();
    }
  } else if (mode.opaque) {
    uses.push({
      name: "subquery",
      alias: "",
      columns: new Set(),
      opaque: true,
    });
  }

  return skipTableDecorations(tokens, index, consumed);
}

function skipTableDecorations(tokens: Token[], start: number, consumed: Set<number>): number {
  let index = start;
  while (index < tokens.length) {
    const hinted = skipIndexHint(tokens, index, consumed);
    if (hinted !== index) {
      index = hinted;
      continue;
    }
    const partitioned = skipPartition(tokens, index, consumed);
    if (partitioned === index) {
      break;
    }
    index = partitioned;
  }
  return index;
}

function skipIndexHint(tokens: Token[], start: number, consumed: Set<number>): number {
  if (
    !isIdent(tokens[start], "use") &&
    !isIdent(tokens[start], "force") &&
    !isIdent(tokens[start], "ignore")
  ) {
    return start;
  }
  let index = start + 1;
  if (!isIdent(tokens[index], "index") && !isIdent(tokens[index], "key")) {
    return start;
  }
  index += 1;
  if (isIdent(tokens[index], "for")) {
    index += 1;
    while (
      tokens[index]?.type === "ident" &&
      ["join", "order", "group", "by"].includes(tokens[index].value.toLowerCase())
    ) {
      index += 1;
    }
  }
  if (!(tokens[index]?.type === "punct" && tokens[index].value === "(")) {
    return start;
  }
  const end = matchingParen(tokens, index);
  if (end < 0) {
    throw new Error("SQL has unbalanced parentheses");
  }
  markConsumed(consumed, start, end + 1);
  return end + 1;
}

function skipPartition(tokens: Token[], start: number, consumed: Set<number>): number {
  if (!isIdent(tokens[start], "partition")) {
    return start;
  }
  if (!(tokens[start + 1]?.type === "punct" && tokens[start + 1].value === "(")) {
    return start;
  }
  const end = matchingParen(tokens, start + 1);
  if (end < 0) {
    throw new Error("SQL has unbalanced parentheses");
  }
  markConsumed(consumed, start, end + 1);
  return end + 1;
}

function assertQualifiedColumns(
  tokens: Token[],
  aliases: Map<string, TableUse>,
  consumed: Set<number>,
): void {
  for (let index = 0; index < tokens.length; index += 1) {
    if (consumed.has(index) || !startsQualified(tokens, index)) {
      continue;
    }
    const parts: string[] = [];
    let cursor = index;
    while (tokens[cursor]?.type === "ident") {
      parts.push(tokens[cursor].value);
      if (
        tokens[cursor + 1]?.type === "punct" &&
        tokens[cursor + 1].value === "." &&
        tokens[cursor + 2]?.type === "ident"
      ) {
        cursor += 2;
        continue;
      }
      break;
    }
    if (parts.length === 2 || parts.length === 3) {
      const column = parts[parts.length - 1];
      const qualifier = parts[parts.length - 2];
      const use = aliases.get(qualifier.toLowerCase());
      if (!use) {
        throw new Error(`Unknown table ${qualifier}`);
      }
      if (!use.opaque && !use.columns.has(column.toLowerCase())) {
        throw new Error(`Unknown column ${qualifier}.${column}`);
      }
    }
    index = cursor;
  }
}

function assertUnqualifiedIdentifiers(
  tokens: Token[],
  uses: TableUse[],
  consumed: Set<number>,
): void {
  const names = new Set<string>();
  const columns = new Set<string>();
  for (const use of uses) {
    if (use.alias !== "") {
      names.add(use.alias.toLowerCase());
    }
    if (!use.opaque) {
      names.add(use.name.toLowerCase());
      for (const column of use.columns) {
        columns.add(column);
      }
    }
  }

  const outputAliases = new Set<string>();
  for (let index = 0; index < tokens.length - 1; index += 1) {
    if (isIdent(tokens[index], "as") && tokens[index + 1]?.type === "ident") {
      outputAliases.add(tokens[index + 1].value.toLowerCase());
    }
  }

  for (let index = 0; index < tokens.length; index += 1) {
    if (consumed.has(index) || startsQualified(tokens, index)) {
      if (startsQualified(tokens, index)) {
        index = endOfQualified(tokens, index);
      }
      continue;
    }
    const token = tokens[index];
    if (token.type !== "ident") {
      continue;
    }
    const lower = token.value.toLowerCase();
    if (tokens[index + 1]?.type === "punct" && tokens[index + 1].value === "(") {
      continue;
    }
    if (isIdent(tokens[index], "collate") || isIdent(tokens[index], "charset")) {
      if (tokens[index + 1]?.type === "ident") {
        index += 1;
      }
      continue;
    }
    if (isIdent(tokens[index], "character") && isIdent(tokens[index + 1], "set")) {
      index += tokens[index + 2]?.type === "ident" ? 2 : 1;
      continue;
    }
    if (isIdent(tokens[index], "using") && tokens[index + 1]?.type === "ident") {
      index += 1;
      continue;
    }
    if (KEYWORDS.has(lower) || names.has(lower) || outputAliases.has(lower) || columns.has(lower)) {
      continue;
    }
    throw new Error(`Unknown column ${token.value}`);
  }
}

function referencedNames(uses: TableUse[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const use of uses) {
    if (use.opaque || seen.has(use.name)) {
      continue;
    }
    seen.add(use.name);
    names.push(use.name);
  }
  return names;
}

function startsQualified(tokens: Token[], index: number): boolean {
  return (
    tokens[index]?.type === "ident" &&
    tokens[index + 1]?.type === "punct" &&
    tokens[index + 1].value === "." &&
    tokens[index + 2]?.type === "ident"
  );
}

function endOfQualified(tokens: Token[], index: number): number {
  let cursor = index;
  while (
    tokens[cursor]?.type === "ident" &&
    tokens[cursor + 1]?.type === "punct" &&
    tokens[cursor + 1].value === "." &&
    tokens[cursor + 2]?.type === "ident"
  ) {
    cursor += 2;
  }
  return cursor;
}

function readQualifiedName(
  tokens: Token[],
  index: number,
): { parts: string[]; next: number } | null {
  if (tokens[index]?.type !== "ident") {
    return null;
  }
  const parts = [tokens[index].value];
  let next = index + 1;
  while (
    tokens[next]?.type === "punct" &&
    tokens[next].value === "." &&
    tokens[next + 1]?.type === "ident"
  ) {
    parts.push(tokens[next + 1].value);
    next += 2;
  }
  return { parts, next };
}

function matchingParen(tokens: Token[], openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "punct" && token.value === "(") {
      depth += 1;
    } else if (token.type === "punct" && token.value === ")") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return -1;
}

function isFromOrJoin(token: Token | undefined): boolean {
  return (
    token?.type === "ident" &&
    (token.value.toLowerCase() === "from" ||
      token.value.toLowerCase() === "join" ||
      token.value.toLowerCase() === "straight_join")
  );
}

function isIdent(token: Token | undefined, value: string): token is { type: "ident"; value: string } {
  return token?.type === "ident" && token.value.toLowerCase() === value;
}

function markConsumed(consumed: Set<number>, start: number, end: number): void {
  for (let index = start; index < end; index += 1) {
    consumed.add(index);
  }
}

function stripCommentsAndStrings(sql: string): string {
  let result = "";
  let index = 0;
  while (index < sql.length) {
    const current = sql[index];
    const next = sql[index + 1];
    if (
      current === "-" &&
      next === "-" &&
      (sql[index + 2] === undefined || /[\s]/.test(sql[index + 2] ?? ""))
    ) {
      index += 2;
      while (index < sql.length && sql[index] !== "\n") {
        index += 1;
      }
      result += " ";
      continue;
    }
    if (current === "#") {
      while (index < sql.length && sql[index] !== "\n") {
        index += 1;
      }
      result += " ";
      continue;
    }
    if (current === "/" && next === "*") {
      index += 2;
      while (index < sql.length && !(sql[index] === "*" && sql[index + 1] === "/")) {
        index += 1;
      }
      index = Math.min(sql.length, index + 2);
      result += " ";
      continue;
    }
    if (current === "'" || current === '"') {
      const quote = current;
      index += 1;
      while (index < sql.length) {
        if (sql[index] === "\\") {
          index += 2;
          continue;
        }
        if (sql[index] === quote && sql[index + 1] === quote) {
          index += 2;
          continue;
        }
        if (sql[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      result += "''";
      continue;
    }
    if (current === "`") {
      const start = index;
      index += 1;
      while (index < sql.length) {
        if (sql[index] === "`" && sql[index + 1] === "`") {
          index += 2;
          continue;
        }
        if (sql[index] === "`") {
          index += 1;
          break;
        }
        index += 1;
      }
      result += sql.slice(start, index);
      continue;
    }
    result += current;
    index += 1;
  }
  return result;
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < sql.length) {
    const current = sql[index];
    if (/\s/.test(current)) {
      index += 1;
      continue;
    }
    if (current === "`") {
      let cursor = index + 1;
      let value = "";
      while (cursor < sql.length) {
        if (sql[cursor] === "`" && sql[cursor + 1] === "`") {
          value += "`";
          cursor += 2;
          continue;
        }
        if (sql[cursor] === "`") {
          cursor += 1;
          break;
        }
        value += sql[cursor];
        cursor += 1;
      }
      tokens.push({ type: "ident", value });
      index = cursor;
      continue;
    }
    if (/[A-Za-z_\u0080-\uFFFF]/.test(current)) {
      let cursor = index + 1;
      while (cursor < sql.length && /[A-Za-z0-9_$\u0080-\uFFFF]/.test(sql[cursor])) {
        cursor += 1;
      }
      tokens.push({ type: "ident", value: sql.slice(index, cursor) });
      index = cursor;
      continue;
    }
    const numeric =
      /[0-9]/.test(current) || (current === "." && /[0-9]/.test(sql[index + 1] ?? ""));
    if (numeric) {
      let cursor = index + 1;
      while (cursor < sql.length && /[0-9.eE+-]/.test(sql[cursor])) {
        cursor += 1;
      }
      tokens.push({ type: "other", value: sql.slice(index, cursor) });
      index = cursor;
      continue;
    }
    tokens.push({ type: "punct", value: current });
    index += 1;
  }
  return tokens;
}
