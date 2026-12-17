export type DiscoveredColumn = {
  name: string;
  ordinalPosition: number;
};

export type DiscoveredRelation = {
  constraintName: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  direction: "outgoing" | "incoming";
};

export type DiscoveredTable = {
  name: string;
  ddl: string;
  columns: DiscoveredColumn[];
};

export type DiscoveredSchema = {
  schemaName: string;
  tables: DiscoveredTable[];
  relations: DiscoveredRelation[];
};