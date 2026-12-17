import type { Column } from "../types/index.ts";

type Props = {
  columns: Column[];
};

function descriptionText(description: string | null): string {
  const trimmed = description?.trim();
  return trimmed ? trimmed : "—";
}

export function ColumnList({ columns }: Props) {
  const ordered = [...columns].sort(
    (a, b) => a.ordinalPosition - b.ordinalPosition,
  );

  return (
    <section>
      <h2 className="text-xs font-medium tracking-wide text-stone-500 uppercase">
        Columns
      </h2>
      {ordered.length === 0 ? (
        <p className="mt-2 text-sm text-stone-500">No columns</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-lg border border-stone-200 bg-white">
          <table className="w-full min-w-[24rem] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-stone-200 text-stone-500">
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Description</th>
              </tr>
            </thead>
            <tbody>
              {ordered.map((column) => (
                <tr key={column.id} className="border-b border-stone-100 last:border-b-0">
                  <td className="px-4 py-2.5 font-mono text-stone-900">
                    {column.name}
                  </td>
                  <td className="px-4 py-2.5 whitespace-pre-wrap text-stone-600">
                    {descriptionText(column.description)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
