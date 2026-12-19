// Display only. The same identifier gets the same label in the panel, tabs and grid.
import { ENGINE } from "./model.js";

export const MASK = "••••••";
const words = {
  database: ["atlas", "harbor", "meadow", "orbit", "summit", "willow"],
  schema: ["app", "store", "core", "portal", "archive", "studio"],
  table: ["orders", "books", "items", "stores", "authors", "topics", "events", "tags"],
  column: ["code", "title", "amount", "region", "status", "rank", "label", "score"],
};

export function alias(kind, value) {
  let hash = 2166136261;
  for (const ch of value) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619) >>> 0;
  const pool = words[kind];
  const lower = value.toLowerCase();
  let word = "sample";
  for (let i = 0; i < pool.length; i++) {
    const candidate = pool[(hash + i) % pool.length];
    if (!lower.includes(candidate)) {
      word = candidate;
      break;
    }
  }
  const suffix = Math.floor(hash / pool.length) % 10000;
  return word + "_" + suffix;
}

export function privateConnection(c) {
  const engine = ENGINE[c.Engine] || "Database";
  const name = alias("database", JSON.stringify([c.Engine, c.Database, c.Source, c.Port, c.User]));
  return { engine, name, full: engine + " · " + name };
}

// Drivers can return user-defined types and even enum literals. Only show known types.
const types = new Set(
  (
    "int integer smallint bigint tinyint mediumint int2 int4 int8 serial bigserial real float float4 float8 " +
    "double decimal numeric money bit bool boolean char varchar text longtext mediumtext tinytext " +
    "character date time timestamp timestamptz datetime interval year uuid binary varbinary blob bytea json jsonb xml"
  ).split(" "),
);
export function privateType(value) {
  const type = (value || "")
    .toLowerCase()
    .replace(/^unsigned /, "")
    .replace(/\(\d+(?:, *\d+)?\)$/, "");
  return types.has(type) || type === "double precision" || type === "character varying" ? type : "";
}

// Catalogs contain identifiers, defaults and whole SQL expressions. Only interpret
// trusted catalog fields, never a query result with the same headings.
export function privateCell(mode, field, value) {
  if (value == null || mode === "data" || mode === "run" || mode === "explain") return MASK;
  const key = field.toLowerCase();
  if (mode === "structure") {
    if (key === "type" || key === "data_type") return privateType(value) || MASK;
    if (key === "pk") return value === "0" ? "" : "PK";
    if (key === "name" || key === "column_name") return alias("column", value);
  }
  if (mode === "indexes" || mode === "relations") {
    if (key === "table" || key === "referenced_table_name") return alias("table", value);
    if (["column_name", "referenced_column_name", "from", "to"].includes(key)) return alias("column", value);
  }
  return MASK;
}
