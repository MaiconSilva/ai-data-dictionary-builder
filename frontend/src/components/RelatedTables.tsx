import { Link } from "react-router-dom";
import type { RelatedTable } from "../types/index.ts";

type Props = {
  databaseId: number;
  tables: RelatedTable[];
};

export function RelatedTables({ databaseId, tables }: Props) {
  const unique = new Map<number, RelatedTable>();
  for (const table of tables) {
    if (!unique.has(table.id)) {
      unique.set(table.id, table);
    }
  }
  const related = [...unique.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  return (
    <section>
      <h2 className="text-xs font-medium tracking-wide text-stone-500 uppercase">
        Related tables
      </h2>
      {related.length === 0 ? (
        <p className="mt-2 text-sm text-stone-500">No related tables</p>
      ) : (
        <ul className="mt-3 flex flex-wrap gap-2">
          {related.map((table) => (
            <li key={table.id}>
              <Link
                to={`/databases/${databaseId}/tables/${table.id}`}
                className="inline-flex items-center gap-1 rounded-full border border-stone-300 bg-white px-3 py-1 font-mono text-sm text-stone-800 hover:border-teal-700 hover:text-teal-900"
              >
                {table.name}
                <span aria-hidden="true">↗</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
