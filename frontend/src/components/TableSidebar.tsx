import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { TableSummary } from "../types/index.ts";

type Props = {
  databaseId: number | null;
  tables: TableSummary[];
  selectedId: number | null;
  loading: boolean;
  error: string | null;
  imported: boolean;
  onRetry: () => void;
};

export function TableSidebar({
  databaseId,
  tables,
  selectedId,
  loading,
  error,
  imported,
  onRetry,
}: Props) {
  const [query, setQuery] = useState("");

  const visibleTables = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...tables]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((table) => table.name.toLowerCase().includes(needle));
  }, [query, tables]);

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <h2 className="mb-2 text-xs font-medium tracking-wide text-stone-500 uppercase">
        Tables
      </h2>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search tables"
        className="mb-3 w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm outline-none placeholder:text-stone-400 focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20"
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && (
          <p className="px-2 py-3 text-sm text-stone-500">Loading tables…</p>
        )}
        {!loading && error && (
          <div className="px-2 py-3 text-sm">
            <p className="text-red-700">{error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 text-teal-800 underline"
            >
              Retry
            </button>
          </div>
        )}
        {!loading && !error && tables.length === 0 && (
          <p className="px-2 py-3 text-sm text-stone-500">
            {imported
              ? "This database has no tables."
              : "No tables yet. Edit this database to run schema discovery."}
          </p>
        )}
        {!loading && !error && tables.length > 0 && visibleTables.length === 0 && (
          <p className="px-2 py-3 text-sm text-stone-500">
            No tables match your search.
          </p>
        )}
        {!loading && !error && databaseId !== null && (
          <ul className="space-y-0.5 pb-4">
            {visibleTables.map((table) => {
              const selected = table.id === selectedId;
              return (
                <li key={table.id}>
                  <Link
                    to={`/databases/${databaseId}/tables/${table.id}`}
                    aria-current={selected ? "page" : undefined}
                    className={`block rounded-md px-2.5 py-1.5 font-mono text-sm ${
                      selected
                        ? "bg-teal-800 font-medium text-white"
                        : "text-stone-800 hover:bg-stone-200/70"
                    }`}
                  >
                    {table.name}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
