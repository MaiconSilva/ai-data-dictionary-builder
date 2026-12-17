import "dotenv/config";
import { buildApp } from "./app.js";
import { assertEncryptionKey } from "./modules/database/encryption.service.js";
import { closePools, initPools } from "./modules/database/index.js";

const port = Number(process.env.PORT ?? 3000);

function listenHost(): string {
  const host = process.env.HOST ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error(
      "HOST must be a loopback address while the API has no authentication",
    );
  }
  return host;
}

async function main(): Promise<void> {
  assertEncryptionKey();
  const host = listenHost();
  await initPools();
  const app = await buildApp();

  await app.listen({ port, host });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down");
    await app.close();
    await closePools();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});