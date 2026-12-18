import type { RowDataPacket } from "mysql2/promise";
import { loadAiConfig } from "../ai/ai.service.js";
import { getDictPool } from "../database/pools.js";
import {
  loadEmbeddingConfig,
  runEmbeddingGeneration,
} from "../embeddings/embedding.service.js";
import {
  releaseDatabaseGeneration,
  reserveDatabaseGeneration,
} from "./dictionary-agent.service.js";
import { runDictionaryGeneration } from "./dictionary-generation.service.js";
import { runDescriptionRefinement } from "./semantic-refinement.service.js";

export type DictionaryBuildStart =
  | { status: "not_found" }
  | { status: "already_running" }
  | { status: "started"; databaseId: number };

export async function beginDictionaryBuild(
  databaseId: number,
): Promise<DictionaryBuildStart> {
  if (!reserveDatabaseGeneration(databaseId)) {
    return { status: "already_running" };
  }

  try {
    const [rows] = await getDictPool().query<RowDataPacket[]>(
      "SELECT id FROM `databases` WHERE id = ? LIMIT 1",
      [databaseId],
    );
    if (rows.length === 0) {
      releaseDatabaseGeneration(databaseId);
      return { status: "not_found" };
    }

    loadAiConfig();
    loadEmbeddingConfig();

    void runDictionaryBuild(databaseId)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`Dictionary build stopped. ${message}`);
      })
      .finally(() => {
        releaseDatabaseGeneration(databaseId);
      });

    return { status: "started", databaseId };
  } catch (error) {
    releaseDatabaseGeneration(databaseId);
    throw error;
  }
}

async function runDictionaryBuild(databaseId: number): Promise<void> {
  console.log("Dictionary build — descriptions");
  await runDictionaryGeneration(databaseId);
  console.log("Dictionary build — refinement");
  await runDescriptionRefinement(databaseId);
  console.log("Dictionary build — embeddings");
  await runEmbeddingGeneration(databaseId);
  console.log("Dictionary build completed.");
}
