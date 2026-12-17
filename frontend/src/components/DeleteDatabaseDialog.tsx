import { useEffect } from "react";

type Props = {
  name: string;
  pending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
};

export function DeleteDatabaseDialog({
  name,
  pending,
  error,
  onCancel,
  onConfirm,
}: Props) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !pending) {
        onCancel();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, pending]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-stone-950/40 px-4"
      onClick={() => {
        if (!pending) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-database-title"
        className="w-full max-w-md rounded-xl border border-stone-200 bg-[#fffdf8] p-6 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="delete-database-title" className="text-lg font-semibold">
          Delete database
        </h2>
        <p className="mt-2 text-sm break-words text-stone-600">
          Delete “{name}”? This removes its tables, columns, and descriptions
          from the dictionary. The source database is not affected.
        </p>
        {error && (
          <p className="mt-3 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            autoFocus
            className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
          >
            {pending ? "Deleting…" : "Delete database"}
          </button>
        </div>
      </div>
    </div>
  );
}
