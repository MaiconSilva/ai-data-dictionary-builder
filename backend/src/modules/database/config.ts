import "dotenv/config";

export type DbConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

export function loadDictDbConfig(): DbConfig {
  return {
    host: optional("DICT_DB_HOST", "127.0.0.1"),
    port: Number(optional("DICT_DB_PORT", "3306")),
    user: required("DICT_DB_USER"),
    password: process.env.DICT_DB_PASSWORD ?? "",
    database: required("DICT_DB_NAME"),
  };
}
