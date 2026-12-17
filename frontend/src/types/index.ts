export type DatabaseSummary = {
  id: number;
  name: string;
  host: string | null;
  port: number;
  schemaName: string | null;
  hasCredentials: boolean;
  imported: boolean;
};

export type DatabaseConfig = {
  id: number;
  name: string;
  host: string | null;
  port: number;
  schemaName: string | null;
  username: string | null;
  hasPassword: boolean;
  imported: boolean;
  connectionLocked: boolean;
};

export type SchemaImportResult = {
  databaseId: number;
  created: boolean;
  tableCount: number;
  relationCount: number;
};

export type TableSummary = {
  id: number;
  name: string;
};

export type Column = {
  id: number;
  name: string;
  ordinalPosition: number;
  description: string | null;
};

export type RelatedTable = {
  id: number;
  name: string;
};

export type ChatResponseType = "message" | "query" | "clarification";

export type ChatResponse = {
  type: ChatResponseType;
  message: string;
  sql?: string;
  tables: string[];
};

export type ChatHistoryTurn = {
  role: "user" | "assistant";
  content: string;
};

export type TableDetail = {
  id: number;
  databaseId: number;
  name: string;
  ddl: string;
  description: string | null;
  columns: Column[];
  relatedTables: RelatedTable[];
};
