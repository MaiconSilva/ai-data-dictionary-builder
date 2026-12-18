import type { Pool, RowDataPacket } from "mysql2/promise";
import { loadAiConfig } from "../ai/ai.service.js";
import { getDictPool } from "../database/pools.js";
import { prepareColumnDescriptionGeneration } from "./column-description.service.js";
import { generateCommonColumnDescriptions } from "./common-column-description.service.js";
import {
  prepareTableDescriptionGeneration,
  releaseDatabaseGeneration,
  reserveDatabaseGeneration,
} from "./dictionary-agent.service.js";

export type DictionaryGenerationStart =
  | { status: "not_found" }
  | { status: "already_running" }
  | {
      status: "completed";
      databaseId: number;
      pendingTables: 0;
      pendingColumns: 0;
    }
  | {
      status: "started";
      databaseId: number;
      pendingTables: number;
      pendingColumns: number;
    };

type PendingCounts = {
  tables: number;
  columns: number;
};

type CountRow = RowDataPacket & {
  pending_tables: number;
  pending_columns: number;
};

export async function beginDictionaryGeneration(
  databaseId: number,
): Promise<DictionaryGenerationStart> {
  if (!reserveDatabaseGeneration(databaseId)) {
    return { status: "already_running" };
  }

  try {
    const pending = await countPending(getDictPool(), databaseId);
    if (pending === null) {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }
    if (pending.tables === 0 && pending.columns === 0) {
      releaseDatabaseGeneration(databaseId);
      console.log("Dictionary generation completed.");
      return {
        status: "completed",
        databaseId,
        pendingTables: 0,
        pendingColumns: 0,
      };
    }

    loadAiConfig();

    void runDictionaryGeneration(databaseId)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`Dictionary generation stopped. ${message}`);
      })
      .finally(() => {
        releaseDatabaseGeneration(databaseId);
      });

    return {
      status: "started",
      databaseId,
      pendingTables: pending.tables,
      pendingColumns: pending.columns,
    };
  } catch (error) {
    releaseDatabaseGeneration(databaseId);
    throw error;
  }
}

export async function runDictionaryGeneration(databaseId: number): Promise<void> {
  console.log("Dictionary generation — table descriptions");
  const tables = await prepareTableDescriptionGeneration(databaseId);
  if (tables.status === "not_found") {
    console.error("Dictionary generation stopped. Database not found");
    return;
  }
  if (tables.status === "idle") {
    console.log("Description generation completed.");
  } else if (!(await tables.run())) {
    console.error("Dictionary generation stopped.");
    return;
  }

  console.log("Dictionary generation — common column descriptions");
  const common = await generateCommonColumnDescriptions(databaseId);
  if (common.status === "not_found") {
    console.error("Dictionary generation stopped. Database not found");
    return;
  }

  console.log("Dictionary generation — column descriptions");
  const columns = await prepareColumnDescriptionGeneration(databaseId);
  if (columns.status === "not_found") {
    console.error("Dictionary generation stopped. Database not found");
    return;
  }
  if (columns.status === "idle") {
    console.log("Column description generation completed.");
  } else if (!(await columns.run())) {
    console.error("Dictionary generation stopped.");
    return;
  }

  console.log("Dictionary generation completed.");
}

async function countPending(
  pool: Pool,
  databaseId: number,
): Promise<PendingCounts | null> {
  const [databases] = await pool.query<RowDataPacket[]>(
    "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
    [databaseId],
  );
  if (databases.length === 0) {
    return null;
  }

  const [rows] = await pool.query<CountRow[]>(
    `SELECT
       (SELECT COUNT(*)
        FROM \`tables\`
        WHERE database_id = ?
          AND (description IS NULL OR TRIM(description) = '')) AS pending_tables,
       (SELECT COUNT(*)
        FROM table_columns c
        INNER JOIN \`tables\` t ON t.id = c.table_id
        WHERE t.database_id = ?
          AND (c.description IS NULL OR TRIM(c.description) = '')) AS pending_columns`,
    [databaseId, databaseId],
  );

  const row = rows[0];
  return {
    tables: Number(row?.pending_tables ?? 0),
    columns: Number(row?.pending_columns ?? 0),
  };
}
