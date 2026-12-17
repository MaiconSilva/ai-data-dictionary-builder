-- Reference DDL for the existing data dictionary database.
-- The application does not create these tables; they already exist.

-- data_dictionary.`databases`
CREATE TABLE `databases` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `host` varchar(255) DEFAULT NULL,
  `port` smallint unsigned NOT NULL DEFAULT '3306',
  `schema_name` varchar(255) DEFAULT NULL,
  `credentials_encrypted` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_databases_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- data_dictionary.`tables`
-- `table_relations` is a JSON array. Each element:
-- {
--   "table_id": <related tables.id>,
--   "direction": "outgoing" | "incoming",
--   "constraint_name": "<fk name>",
--   "column_name": "<column on this table>",
--   "related_column_name": "<column on the related table>"
-- }
-- `embedding` is a JSON array of 384 finite numbers.
-- `embedding_model` is the model id that produced it.
-- `embedding_hash` is the SHA-256 hex digest of the semantic document.
-- A stored embedding is reused when that hash and model id are unchanged.
CREATE TABLE `tables` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `database_id` int unsigned NOT NULL,
  `name` varchar(255) NOT NULL,
  `ddl` longtext NOT NULL,
  `description` text,
  `status` enum('pending','analyzing','blocked','finished') NOT NULL DEFAULT 'pending',
  `version` int unsigned NOT NULL DEFAULT '0',
  `table_relations` json NOT NULL DEFAULT (json_array()),
  `embedding` json DEFAULT NULL,
  `embedding_model` varchar(100) DEFAULT NULL,
  `embedding_hash` char(64) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_tables_database_name` (`database_id`,`name`),
  CONSTRAINT `fk_tables_database` FOREIGN KEY (`database_id`) REFERENCES `databases` (`id`) ON DELETE CASCADE,
  CONSTRAINT `chk_table_relations` CHECK ((json_type(`table_relations`) = _utf8mb4'ARRAY'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- data_dictionary.`table_columns`
-- `description_source` is NULL when the writer is unknown.
-- `rule` is a common_columns match, `ai` is model output, and `human` is a manual edit.
CREATE TABLE `table_columns` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `table_id` int unsigned NOT NULL,
  `name` varchar(255) NOT NULL,
  `ordinal_position` int unsigned NOT NULL,
  `description` text,
  `status` enum('pending','analyzing','blocked','finished') NOT NULL DEFAULT 'pending',
  `version` int unsigned NOT NULL DEFAULT '0',
  `description_source` enum('rule','ai','human') DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_columns_table_name` (`table_id`,`name`),
  CONSTRAINT `fk_columns_table` FOREIGN KEY (`table_id`) REFERENCES `tables` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- data_dictionary.`common_columns`
-- `pattern` and `data_type_pattern` are case-insensitive regular expressions.
-- `data_type_pattern` NULL means the column name match is sufficient.
CREATE TABLE `common_columns` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `pattern` varchar(255) NOT NULL,
  `data_type_pattern` varchar(255) DEFAULT NULL,
  `description` text NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_common_columns_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
