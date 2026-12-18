# Data Dictionary Builder

![Node.js](https://img.shields.io/badge/Node.js-20+-339933?logo=node.js&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-5+-3178C6?logo=typescript&logoColor=white) ![React](https://img.shields.io/badge/React-18+-61DAFB?logo=react&logoColor=black) ![MySQL](https://img.shields.io/badge/MySQL-8+-4479A1?logo=mysql&logoColor=white) ![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

**An agentic AI system for autonomous database documentation, semantic knowledge extraction, and conversational data exploration using RAG and Text-to-SQL.**

Connect a relational database, generate a business-friendly data dictionary with embeddings, and ask natural-language questions about your schema.

![Data Dictionary Builder](docs/assets/screenshot.png)

---

## Project classification

**Agentic AI system with deterministic orchestration**.

| Component | Classification |
|---|---|
| Data Dictionary Builder | Autonomous AI workflow |
| RAG Chatbot | Retrieval-augmented AI assistant (Text-to-SQL proposal) |

### Agentic characteristics

- **Autonomy:** iterates through tables and columns without manual intervention.
- **Contextual reasoning:** uses direct relationships (1-hop related tables) and accumulated descriptions as a local semantic neighborhood, an approximation of a bounded context, so each table is interpreted in its relational context rather than in isolation.
- **Iterative refinement:** reviews previous outputs and keeps, updates, or flags them.
- **Persistent knowledge:** stores descriptions and embeddings for reuse.
- **Decision-making:** determines when to preserve, update, or request clarification.

### Why deterministic orchestration

The application controls the execution sequence rather than delegating planning and tool selection entirely to the LLM. LLM calls are restricted to batched semantic enrichment and question answering, keeping costs predictable, outputs auditable, and the system simple to debug.

---

## Why this exists

Legacy and large operational databases are often poorly documented. Business users cannot safely ask questions without engineering help, and engineers spend time answering schema questions or reverse-engineering tables.

**Data Dictionary Builder** solves this by:

- Discovering schemas, columns, keys, and relationships automatically.
- Using LLMs to transform technical metadata into business-friendly descriptions.
- Storing descriptions and embeddings as persistent knowledge.
- Providing a RAG-powered chatbot that explains the schema and proposes SQL.

It is designed around **controlled autonomy**: deterministic orchestration first, AI only where semantic interpretation adds value.

---

## Key design decisions

| Decision | Why |
|---|---|
| **Deterministic workflow + LLM enrichment** | Reduces cost, hallucinations, and unpredictable behavior. Metadata discovery does not need AI. |
| **Batched semantic analysis** | Controls token usage and LLM cost across large schemas. |
| **Local relational context** | When enriching a table, the LLM receives its directly related tables (FK neighborhood) rather than the whole schema. This approximates a bounded context/aggregate neighborhood, improves semantic accuracy, and keeps prompts small. |
| **Iterative refinement** | Later descriptions reuse relationships and earlier knowledge to improve consistency. |
| **Embedding-based RAG** | Allows the chatbot to retrieve relevant tables/columns instead of sending the whole schema every time. |
| **Metadata-only source inspection** | Source database access uses `information_schema` and `SHOW CREATE TABLE` with a read-only account. |
| **Encrypted source credentials** | Credentials entered in the UI are stored encrypted using `ENCRYPTION_KEY`. |
| **No automatic query execution** | The chatbot generates and explains SQL proposals, but does not execute mutations or arbitrary queries. |


---

## Architecture

```mermaid
flowchart LR
  UI[React + Vite UI] --> API[Fastify API]
  API --> SRC[(Source MySQL<br/>read-only)]
  API --> ORCH[Deterministic Orchestration]
  ORCH --> LLM[DeepSeek LLM]
  ORCH --> DICT[(Dictionary DB<br/>MySQL + embeddings)]
  DICT --> RAG[RAG Retrieval]
  RAG --> CHAT[Conversational Schema Assistant]
  CHAT --> API
```

### Main components

| Component | Responsibility |
|---|---|
| **Data Dictionary Builder** | Walks the source schema and autonomously generates, reviews, refines, and stores table/column descriptions. |
| **Dictionary database** | Stores metadata, descriptions, relationships, and embeddings. |
| **RAG chatbot** | Retrieves relevant dictionary knowledge to answer questions and propose MySQL `SELECT` queries. |

The builder is autonomous within a fixed sequence: it iterates through tables and columns, uses relationships and previously stored descriptions, reviews earlier descriptions, and keeps or updates them. The chat uses the accumulated knowledge rather than the raw source database.

---

## Tech stack

- **Backend:** Node.js 20+, Fastify, TypeScript
- **Frontend:** React, Vite
- **Databases:** MySQL 8 (source and local dictionary database)
- **AI:** DeepSeek API for description generation and chat
- **Retrieval:** Vector embeddings stored with the dictionary
- **Infrastructure:** Docker Compose for local dictionary database

---

## Quick start

### Prerequisites

- Node.js 20+
- Yarn 1
- Docker, for the local dictionary database
- A source MySQL 8 schema, with a read-only account
- A DeepSeek API key, used while building descriptions and answering chat

### 1. Start the local dictionary database

```bash
docker compose up -d
```

| | Default |
|--|---------|
| Host | `127.0.0.1` |
| Port | `3306`, or `MYSQL_HOST_PORT` |
| Database | `data_dictionary` |
| User | `dict_writer` |
| Password | `dict_dev` |
| Root password | `root` |

`backend/schema.sql` is applied on the first start.

- Reset data: `docker compose down -v && docker compose up -d`
- Stop without deleting data: `docker compose down`

### 2. Configure environment variables

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

In `backend/.env`, set:

- Dictionary database connection
- `DEEPSEEK_API_KEY`
- `ENCRYPTION_KEY`

Generate an encryption key:

```bash
openssl rand -base64 32
```

### 3. Install dependencies

```bash
yarn install
```

### 4. Run locally

```bash
yarn dev
```

- API: `http://localhost:3000`
- UI: `http://localhost:5173`

---

## Usage

1. Start the local dictionary database.
2. Register a source MySQL database in the UI and import its schema.
3. Click **Build dictionary**.
   - The server writes descriptions, refines them, then builds embeddings.
   - Progress is visible in the server log.
4. Open **Chat** and ask about the data.

Example questions:

- *"What does 'active customer' mean in this database, and which fields define it?"*
- *"If I want to analyze revenue by sales representative, which entities and relationships are involved?"*
- *"Show monthly revenue by product category for the last 6 months, excluding cancelled orders."*
- *"List customers with overdue invoices older than 30 days, including their total outstanding balance."*
- *"Which resellers generated the highest net revenue last quarter, and how does that compare to the previous quarter?"*
- *"Find orders that were shipped more than 3 days after payment confirmation, ordered by longest delay."*
- *"Which product categories have the highest return rate, and what is the return rate percentage?"*

---

## Safety and boundaries

- Source imports are metadata-only.
- Source database accounts should be read-only.
- Chat does not execute generated SQL; it proposes queries for review.
- Credentials are encrypted at rest.
- LLM calls are intentionally limited to semantic tasks and batched to control cost.
- The dictionary database is intended for local/development execution via Docker Compose.

---

## Roadmap

### Near-term
- **Export Markdown/PDF:** export the dictionary to Markdown/PDF.
- **Controlled query execution in Chat:** allow the chatbot to execute generated `SELECT` queries and return tabular results under strict guardrails.
- **Safe data profiling refinement:** add an optional refinement step that inspects bounded, read-only data samples to better infer table/column purpose.
- **RAG quality and performance:** improve retrieval assertiveness and latency.

### Mid-term
- **Universal database support:** expand beyond MySQL 8 using a hexagonal architecture. A single port (interface) defines metadata-only discovery, and each database engine (e.g., PostgreSQL, SQL Server, Oracle, Snowflake) gets its own adapter implementing that port. The dictionary semantics stay the same for every engine.
- **Evaluation and observability:** add an evaluation set for generated descriptions and SQL proposals, plus cost/token usage, latency, and accuracy dashboards.
- **Schema evolution and diffing:** compare dictionary versions across schema changes and highlight affected tables, descriptions, relationships, and embeddings.

### Long-term
- **Integration:** integrate with data catalogs or documentation platforms.
- **Governance workflows:** support review/approval workflows for description updates, ownership metadata, and audit trails.

---

## Author

**Maicon Pereira da Silva**  
- LinkedIn: [linkedin.com/in/maiconpsilva](https://www.linkedin.com/in/maiconpsilva)
- GitHub: [github.com/MaiconSilva](https://github.com/MaiconSilva)

---

## License

This project is released under the [MIT License](LICENSE). You are free to use, copy, modify, merge, publish, distribute, sublicense, and sell copies, subject to including the copyright and permission notice in Redistributions.
