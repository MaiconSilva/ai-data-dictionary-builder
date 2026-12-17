import mysql, { type Pool, type PoolConnection } from "mysql2/promise";
import { loadDictDbConfig, type DbConfig } from "./config.js";

function createPool(config: DbConfig): Pool {
  return mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 10,
    enableKeepAlive: true,
  });
}

let dictPool: Pool | null = null;

export async function initPools(): Promise<void> {
  dictPool = createPool(loadDictDbConfig());

  const dictConn = await dictPool.getConnection();
  try {
    await dictConn.ping();
  } finally {
    dictConn.release();
  }
}

export function getDictPool(): Pool {
  if (!dictPool) {
    throw new Error("Dictionary pool not initialized");
  }
  return dictPool;
}

export async function withDictTransaction<T>(
  fn: (conn: PoolConnection) => Promise<T>,
): Promise<T> {
  const pool = getDictPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

export async function closePools(): Promise<void> {
  if (!dictPool) {
    return;
  }
  const pool = dictPool;
  dictPool = null;
  await pool.end();
}
