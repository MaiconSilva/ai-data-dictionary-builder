import type { DatabaseSummary } from "../types/index.ts";

type Props = {
  databases: DatabaseSummary[];
  selectedId: number | null;
  onSelect: (id: number) => void;
};

export function DatabaseSelector({ databases, selectedId, onSelect }: Props) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium tracking-wide text-stone-500 uppercase">
        Database
      </span>
      <select
        className="w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-900 shadow-sm outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20"
        value={selectedId ?? ""}
        onChange={(event) => onSelect(Number(event.target.value))}
      >
        {selectedId === null && <option value="">Select a database</option>}
        {databases.map((database) => (
          <option key={database.id} value={database.id}>
            {database.name}
          </option>
        ))}
      </select>
    </label>
  );
}
