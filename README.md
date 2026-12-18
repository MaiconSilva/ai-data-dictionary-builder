# Data Dictionary Builder

Monorepo for a MySQL schema dictionary. Source databases are registered in the UI. The backend reads their metadata and stores it. The frontend explores imported databases, tables, columns, relationships, and DDL.

## Layout

```
backend/     Fastify API
frontend/    React + Vite explorer
```

## Prerequisites

- Node.js 20+
- Yarn 1
- MySQL 8 with:
  - One or more source schemas to introspect. Use a read-only account (`SELECT` on `information_schema` and `SHOW CREATE TABLE`). Those credentials are entered in the UI.
  - The data dictionary schema (`databases`, `tables`, `table_columns`, `common_columns`). `backend/schema.sql` documents that DDL; the app does not create it.

### Local MySQL (Docker)

For development you can run MySQL in Docker instead of installing it locally. The compose file creates the `data_dictionary` database, user `dict_writer`, and applies `backend/schema.sql` on first start.

```bash
docker compose up -d
```

Default credentials (override with `MYSQL_ROOT_PASSWORD` and `MYSQL_PASSWORD` in the shell or a local `.env` next to `docker-compose.yml`):

| Variable | Default |
|----------|---------|
| Root password | `root` |
| Dictionary user | `dict_writer` |
| Dictionary password | `dict_dev` |
| Database | `data_dictionary` |
| Host port | `3306` (`MYSQL_HOST_PORT` to override) |

Point `backend/.env` at the container (use the same host port as in compose):

```env
DICT_DB_HOST=127.0.0.1
DICT_DB_PORT=3306
DICT_DB_USER=dict_writer
DICT_DB_PASSWORD=dict_dev
DICT_DB_NAME=data_dictionary
```

Connect with the MySQL client:

```bash
mysql -h 127.0.0.1 -P 3306 -u dict_writer -pdict_dev data_dictionary
```

Or from inside the container:

```bash
docker compose exec mysql mysql -u dict_writer -pdict_dev data_dictionary
```

Init scripts run only when the data volume is empty. To reset the database:

```bash
docker compose down -v
docker compose up -d
```

Stop MySQL without removing data: `docker compose down`.

## Setup

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
# Edit backend/.env with dictionary credentials, DeepSeek, and ENCRYPTION_KEY.
# Generate the key with: openssl rand -base64 32

yarn install:all
```

## Run

```bash
yarn dev            # backend + frontend (http://localhost:3000 and :5173)
yarn dev:backend    # http://localhost:3000
yarn dev:frontend   # http://localhost:5173
```

Production:

```bash
yarn build
yarn start
```

`frontend/.env` sets `VITE_API_URL` (default `http://localhost:3000`). The API allows that origin through `CORS_ORIGIN`.

## API

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/databases` | List databases. Passwords are omitted. |
| `GET` | `/databases/:id` | Connection settings for editing. The password is omitted. |
| `POST` | `/databases` | Register a database and store encrypted credentials. |
| `PATCH` | `/databases/:id` | Update settings. Omit `password` to keep the saved one. |
| `DELETE` | `/databases/:id` | Delete dictionary metadata for that database. |
| `POST` | `/databases/test-connection` | Test credentials without saving them. |
| `POST` | `/databases/:id/test-connection` | Test the saved credentials. |
| `POST` | `/databases/:id/import` | Discover the schema and import it. |
| `GET` | `/databases/:id/tables` | List tables for a database |
| `GET` | `/tables/:id` | Table DDL, columns, and related tables |
| `POST` | `/databases/:id/generate-descriptions` | Fill empty table descriptions from stored DDL via DeepSeek. Returns immediately; progress is logged by the server. |
| `POST` | `/databases/:id/generate-common-column-descriptions` | Fill empty conventional column descriptions from `common_columns` rules. No model calls. |
| `POST` | `/databases/:id/generate-column-descriptions` | Fill remaining empty column descriptions via DeepSeek, in batches of up to five columns. Returns immediately; progress is logged by the server. |
| `POST` | `/databases/:id/generate` | Run table descriptions, common column descriptions, then the remaining column descriptions. Returns immediately; progress is logged by the server. |
| `POST` | `/databases/:id/refine-descriptions` | Record column provenance, then review existing table descriptions and AI column descriptions once. Returns immediately; the summary is logged by the server. |
| `POST` | `/databases/:id/generate-embeddings` | Embed each documented table locally. Returns immediately; the summary is logged by the server. |
| `POST` | `/databases/:id/chat` | Answer a question about one database from its dictionary. May return a message, a MySQL `SELECT`, or a clarification. Does not execute SQL. |

### Example

```bash
curl http://localhost:3000/databases
curl http://localhost:3000/databases/1
curl -X POST http://localhost:3000/databases/1/test-connection
curl -X POST http://localhost:3000/databases/1/import
curl http://localhost:3000/databases/1/tables
curl http://localhost:3000/tables/1
curl -X POST http://localhost:3000/databases/1/generate-descriptions
curl -X POST http://localhost:3000/databases/1/generate-common-column-descriptions
curl -X POST http://localhost:3000/databases/1/generate-column-descriptions
curl -X POST http://localhost:3000/databases/1/generate
curl -X POST http://localhost:3000/databases/1/refine-descriptions
curl -X POST http://localhost:3000/databases/1/generate-embeddings
curl -X POST http://localhost:3000/databases/1/chat \
  -H 'Content-Type: application/json' \
  -d '{"message":"How many reports were registered per clinic?"}'
```

## Behavior

- **Source DB:** only metadata queries (`information_schema`, `SHOW CREATE TABLE`). No row reads or writes on application tables. Each test or import opens a temporary connection, sets the session to read-only, and closes it afterward. Loopback hosts connect without TLS. Every other host must present a certificate Node.js can verify. Amazon RDS hosts use the RDS CA bundle shipped with `mysql2`.
- **Credentials:** username and password are encrypted together with AES-256-GCM (`ENCRYPTION_KEY` in `backend/.env`) before they are stored. GET responses never include the password or the ciphertext.
- **Import:** `POST /databases/:id/import` uses the saved connection. The first import stores tables, columns, and foreign keys in one transaction. A later import leaves those rows and their descriptions untouched. After a database has imported tables and a saved host and schema, those three connection fields cannot be changed.
- **Delete:** `DELETE /databases/:id` removes that database's dictionary metadata. It does not drop anything on the source server.
- **UI:** databases can be added, edited, tested, imported, and deleted from the sidebar. Database and table selection live in the URL (`/databases/:id/tables/:tableId`), so back, forward, and refresh keep the same view.
- **New records:** `description` is `NULL`, `status` is `pending`, `version` is `0`. Foreign keys are stored on `tables.table_relations` as a JSON array of `{ table_id, direction, constraint_name, column_name, related_column_name }`. `table_id` is the related table's id. `outgoing` is a foreign key on this table; `incoming` is a foreign key that points at this table.
- **Descriptions:** `POST /databases/:id/generate-descriptions` walks that database's tables by id and asks DeepSeek for a plain-text description when `description` is empty. Each success is saved immediately and is never overwritten. An invalid model response is tried up to 3 times. If it still fails, that table is left empty and the run continues with the next table. The next call retries the tables that are still empty. Only one description generation run per database is active in this process. The job reads the dictionary database only. Set `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, and optionally `DEEPSEEK_TIMEOUT_MS` in `backend/.env`.
- **Common columns:** `POST /databases/:id/generate-common-column-descriptions` loads rules from `common_columns` and writes `table_columns.description` when a column name matches exactly one rule. Patterns are case-insensitive, so `created_at`, `createdAt`, and `CREATED_AT` can share a rule. A rule with `data_type_pattern` also requires the column's base type, read from the stored table DDL; that rule is ignored when the type cannot be read or does not match. A description written here sets `description_source` to `rule`. Existing descriptions, `status`, and `version` stay as they are. The call reads the dictionary database only and does not call a model. The response is `{ databaseId, analyzed, updated, skipped }`.
- **Dictionary:** `POST /databases/:id/generate` runs the full description process for one database, in order: table descriptions, common column descriptions, then the remaining column descriptions. Each step uses the same rules as its own endpoint and skips descriptions that already exist. Column descriptions therefore see the table descriptions and common column descriptions saved earlier in the same run. A table that still has no valid description after 3 attempts is left empty and the run continues. A failure in a later step stops the run; the next call continues from the remaining empty descriptions. The response is `{ databaseId, status, pendingTables, pendingColumns }`. `pendingColumns` counts empty columns before common-column rules run.
- **Column descriptions:** `POST /databases/:id/generate-column-descriptions` walks that database's tables by id and asks DeepSeek for a business description of each column whose description is empty. Columns from one table are sent in batches of up to five. Each request includes that table's name, DDL, and business description, the same fields for directly related tables, the table's existing column descriptions, and the names in the current batch. Descriptions saved from an earlier batch are included in the next batch for that table. A description longer than 25 words, a response whose column names do not match the batch, or any other invalid model response is not saved. The batch is retried once; a second failure stops the run. A `null` description is left empty and logged. The next call continues from the remaining empty descriptions. A description written here sets `description_source` to `ai`. Existing descriptions, `status`, and `version` stay as they are. The response is `{ databaseId, status, pending }`, where `pending` is the number of empty columns when the run starts.
- **Embeddings:** `POST /databases/:id/generate-embeddings` stores one local embedding for each table that already has a description. The semantic document includes the database and table names, the table description, column names and descriptions, and the names and descriptions of directly related tables. DDL, credentials, and source rows are not included. Column and related-table lines are ordered deterministically, and the document is hashed with SHA-256. A table is skipped when its stored embedding, model id, and hash still match. A description change, including a related table, changes the hash and the embedding is generated again. The model is `Xenova/multilingual-e5-small` (`EMBEDDING_MODEL`), 384 dimensions, loaded once per process and executed locally with mean pooling and L2 normalization. Text beyond 512 tokens is split, embedded, averaged, and normalized into one vector. The same per-database lock used by description generation prevents a second run. The job reads the dictionary database only. The start response is `{ databaseId, status, tables }`. When every documented table is already current, the response is `{ databaseId, status, analyzed, generated, skipped, failed }`. When a run finishes, the server logs `{ databaseId, analyzed, generated, skipped, failed }`.
- **Chat:** `POST /databases/:id/chat` answers from the dictionary for that database only. The question is embedded with the same local model used for indexing (`query` prefix, cosine similarity) and the five closest documented tables are loaded with exact table-name matches and their directly related tables. The prompt includes DDL, table descriptions, and column descriptions, within a fixed context budget. DeepSeek replies with `message`, `query`, or `clarification`. A `query` is a single MySQL `SELECT` whose tables and columns must already exist in the dictionary. The response lists those table names. Nothing is executed, and the source database is not contacted. Optional `history` carries earlier `{ role, content }` turns so a follow-up can stay on the same subject. The UI keeps that history in memory and clears it when the selected database changes.
- **Refinement:** `POST /databases/:id/refine-descriptions` reviews existing descriptions once for one database. It first backfills `description_source` where that value is still `NULL`. A column whose description is exactly the single common-column rule that applies to it becomes `rule`. A non-empty description that those rules did not write becomes `ai`, because model generation is the other writer. An empty description, an ambiguous rule match, or rule text on a column the rule would not accept stays `NULL`. Tables with a description are reviewed first, in id order. Each request sees the table DDL and description, that table's columns, directly related tables, and relationship metadata loaded at the start of the pass. Columns with an existing description and `description_source` `ai` are reviewed afterward, in batches of five. That pass sees the table descriptions saved by the first pass and the column descriptions loaded at its own start, including rule-written columns. `keep` and `needs_clarification` leave the text unchanged; `needs_clarification` is logged. `update` is saved only when the text changes, and then `version` increases by one. `status` and `description_source` stay as they are. An invalid model response is retried once and then skipped. The same per-database lock used by description generation prevents a second generation or refinement run. The start response is `{ databaseId, status, tables, columns }`, where `tables` and `columns` are the counts to review. When the run finishes, the server logs `{ tables: { analyzed, updated, kept, needsClarification }, columns: { analyzed, updated, kept, needsClarification } }`.
