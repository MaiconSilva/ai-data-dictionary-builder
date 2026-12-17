import type { TableDetail } from "../types/index.ts";
import { ColumnList } from "./ColumnList.tsx";
import { DdlViewer } from "./DdlViewer.tsx";
import { RelatedTables } from "./RelatedTables.tsx";

type Props = {
  databaseName: string | null;
  table: TableDetail | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
};

function tableDescription(description: string | null): string {
  const trimmed = description?.trim();
  return trimmed ? trimmed : "No description available";
}

export function TableDetails({
  databaseName,
  table,
  loading,
  error,
  onRetry,
}: Props) {
  if (loading) {
    return <p className="text-sm text-stone-500">Loading table…</p>;
  }

  if (error) {
    return (
      <div>
        <p className="text-sm text-red-700">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 text-sm text-teal-800 underline"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!table) {
    return (
      <div className="max-w-md">
        <h1 className="text-2xl font-semibold tracking-tight">Data Dictionary</h1>
        <p className="mt-2 text-sm text-stone-600">
          Select a table to view its columns and relationships.
        </p>
      </div>
    );
  }

  return (
    <article className="max-w-4xl space-y-8">
      <header>
        {databaseName && (
          <p className="font-mono text-sm text-stone-500">{databaseName}</p>
        )}
        <h1 className="mt-1 text-3xl font-semibold tracking-tight text-stone-950">
          {table.name}
        </h1>
      </header>

      <section>
        <h2 className="text-xs font-medium tracking-wide text-stone-500 uppercase">
          Description
        </h2>
        <p className="mt-2 text-sm whitespace-pre-wrap text-stone-700">
          {tableDescription(table.description)}
        </p>
      </section>

      <RelatedTables databaseId={table.databaseId} tables={table.relatedTables} />
      <ColumnList columns={table.columns} />
      <DdlViewer ddl={table.ddl} />
    </article>
  );
}
