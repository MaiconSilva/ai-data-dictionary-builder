import { useEffect, useState } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router-dom";
import { ChatPanel } from "./components/ChatPanel.tsx";
import { DatabaseFormModal } from "./components/DatabaseFormModal.tsx";
import { DatabaseSelector } from "./components/DatabaseSelector.tsx";
import { DeleteDatabaseDialog } from "./components/DeleteDatabaseDialog.tsx";
import { TableDetails } from "./components/TableDetails.tsx";
import { TableSidebar } from "./components/TableSidebar.tsx";
import {
  buildDictionary,
  deleteDatabase,
  getTable,
  isAbortError,
  listDatabases,
  listTables,
} from "./services/api.ts";
import type { DatabaseSummary, TableDetail, TableSummary } from "./types/index.ts";

function parseId(value: string | undefined): number | null {
  if (!value) {
    return null;
  }
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }
  return id;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function DictionaryPage() {
  const { databaseId: databaseIdParam, tableId: tableIdParam } = useParams();
  const navigate = useNavigate();
  const databaseId = parseId(databaseIdParam);
  const tableId = parseId(tableIdParam);

  const [databases, setDatabases] = useState<DatabaseSummary[] | null>(null);
  const [databasesError, setDatabasesError] = useState<string | null>(null);
  const [databasesRequest, setDatabasesRequest] = useState(0);

  const [tables, setTables] = useState<TableSummary[]>([]);
  const [tablesLoading, setTablesLoading] = useState(false);
  const [tablesError, setTablesError] = useState<string | null>(null);
  const [tablesRequest, setTablesRequest] = useState(0);

  const [table, setTable] = useState<TableDetail | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [tableRequest, setTableRequest] = useState(0);

  const [form, setForm] = useState<
    { mode: "create" } | { mode: "edit"; id: number } | null
  >(null);
  const [deleteTarget, setDeleteTarget] = useState<DatabaseSummary | null>(
    null,
  );
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [buildPending, setBuildPending] = useState(false);
  const [buildStatus, setBuildStatus] = useState<{
    databaseId: number;
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    listDatabases(controller.signal)
      .then((result) => {
        setDatabases(result.databases);
        setDatabasesError(null);
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          return;
        }
        setDatabases(null);
        setDatabasesError(errorMessage(error));
      });
    return () => controller.abort();
  }, [databasesRequest]);

  const selectedDatabase =
    databases?.find((database) => database.id === databaseId) ?? null;

  useEffect(() => {
    if (databases === null) {
      return;
    }
    if (!selectedDatabase) {
      setTables([]);
      setTablesLoading(false);
      setTablesError(databaseId === null ? null : "Database not found");
      return;
    }

    const controller = new AbortController();
    setTables([]);
    setTablesLoading(true);
    setTablesError(null);
    listTables(selectedDatabase.id, controller.signal)
      .then((result) => {
        setTables(result.tables);
        setTablesLoading(false);
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          return;
        }
        setTables([]);
        setTablesError(errorMessage(error));
        setTablesLoading(false);
      });
    return () => controller.abort();
  }, [databaseId, databases, selectedDatabase, tablesRequest]);

  useEffect(() => {
    if (databases === null) {
      return;
    }
    if (tableId === null || !selectedDatabase) {
      setTable(null);
      setTableLoading(false);
      setTableError(
        tableId !== null && databaseId !== null && !selectedDatabase
          ? "Database not found"
          : null,
      );
      return;
    }

    const controller = new AbortController();
    setTable(null);
    setTableLoading(true);
    setTableError(null);
    getTable(tableId, controller.signal)
      .then((result) => {
        if (result.table.databaseId !== selectedDatabase.id) {
          setTable(null);
          setTableError("Table not found");
        } else {
          setTable(result.table);
        }
        setTableLoading(false);
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          return;
        }
        setTable(null);
        setTableError(errorMessage(error));
        setTableLoading(false);
      });
    return () => controller.abort();
  }, [databaseId, databases, selectedDatabase, tableId, tableRequest]);

  async function handleBuildDictionary() {
    if (!selectedDatabase || buildPending || !selectedDatabase.imported) {
      return;
    }
    const databaseId = selectedDatabase.id;
    setBuildPending(true);
    setBuildStatus(null);
    try {
      await buildDictionary(databaseId);
      setBuildStatus({
        databaseId,
        tone: "ok",
        text: "Build started. Descriptions, refinement, and embeddings run on the server.",
      });
    } catch (error) {
      setBuildStatus({
        databaseId,
        tone: "error",
        text: errorMessage(error),
      });
    } finally {
      setBuildPending(false);
    }
  }

  function handleSaved(database: { id: number; name: string }) {
    setDatabases((current) => {
      if (!current) return current;
      if (current.some((item) => item.id === database.id)) {
        return current.map((item) =>
          item.id === database.id ? { ...item, name: database.name } : item,
        );
      }
      return [
        {
          id: database.id,
          name: database.name,
          host: null,
          port: 3306,
          schemaName: null,
          hasCredentials: true,
          imported: false,
        },
        ...current,
      ];
    });
    setDatabasesRequest((value) => value + 1);
    if (databaseId !== database.id) {
      navigate(`/databases/${database.id}`);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await deleteDatabase(deleteTarget.id);
      const remaining = (databases ?? []).filter(
        (item) => item.id !== deleteTarget.id,
      );
      setDatabases(remaining);
      if (databaseId === deleteTarget.id) {
        navigate(remaining[0] ? `/databases/${remaining[0].id}` : "/", {
          replace: true,
        });
      }
      setDeleteTarget(null);
      setDatabasesRequest((value) => value + 1);
    } catch (error) {
      setDeleteError(errorMessage(error));
    } finally {
      setDeletePending(false);
    }
  }

  const overlays = (
    <>
      {form && (
        <DatabaseFormModal
          mode={form.mode}
          databaseId={form.mode === "edit" ? form.id : null}
          onClose={() => setForm(null)}
          onSaved={handleSaved}
          onImported={(id) => {
            setDatabasesRequest((value) => value + 1);
            setTablesRequest((value) => value + 1);
            if (databaseId !== id) {
              navigate(`/databases/${id}`);
            }
          }}
        />
      )}
      {deleteTarget && (
        <DeleteDatabaseDialog
          name={deleteTarget.name}
          pending={deletePending}
          error={deleteError}
          onCancel={() => {
            if (!deletePending) {
              setDeleteTarget(null);
              setDeleteError(null);
            }
          }}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </>
  );

  if (databases === null && !databasesError) {
    return (
      <CenteredMessage title="Data Dictionary" message="Loading databases…" />
    );
  }

  if (databasesError) {
    return (
      <>
        <CenteredMessage
          title="Data Dictionary"
          message={databasesError}
          onRetry={() => setDatabasesRequest((value) => value + 1)}
        />
        {overlays}
      </>
    );
  }

  if (databases && databases.length === 0) {
    return (
      <>
        <div className="grid min-h-screen place-items-center px-6">
          <div className="max-w-md text-center">
            <h1 className="text-2xl font-semibold tracking-tight">
              Data Dictionary
            </h1>
            <p className="mt-2 text-sm text-stone-600">No databases yet.</p>
            <button
              type="button"
              onClick={() => setForm({ mode: "create" })}
              className="mt-4 rounded-md bg-teal-800 px-3 py-2 text-sm font-medium text-white hover:bg-teal-900"
            >
              Add database
            </button>
          </div>
        </div>
        {overlays}
      </>
    );
  }

  if (databases && databaseId === null) {
    return (
      <>
        <Navigate to={`/databases/${databases[0].id}`} replace />
        {overlays}
      </>
    );
  }

  return (
    <>
    <div className="min-h-screen lg:grid lg:h-screen lg:grid-cols-[18rem_minmax(0,1fr)] lg:overflow-hidden">
      <aside className="flex max-h-[50vh] flex-col border-b border-stone-200 bg-[#fffdf8] px-4 py-5 lg:max-h-none lg:h-screen lg:border-r lg:border-b-0">
        <h1 className="mb-5 text-lg font-semibold tracking-tight">
          Data Dictionary
        </h1>
        <section className="mb-6 space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-stone-500 uppercase">
            Database
          </h2>
          <button
            type="button"
            onClick={() => setForm({ mode: "create" })}
            className="flex w-full items-center justify-center gap-2 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 shadow-sm hover:border-teal-700 hover:text-teal-900"
          >
            <IconPlus className="h-4 w-4 shrink-0" />
            Add database
          </button>
          <DatabaseSelector
            databases={databases ?? []}
            selectedId={selectedDatabase?.id ?? null}
            onSelect={(id) => navigate(`/databases/${id}`)}
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!selectedDatabase}
              onClick={() =>
                selectedDatabase &&
                setForm({ mode: "edit", id: selectedDatabase.id })
              }
              className="flex flex-1 items-center justify-center gap-2 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 shadow-sm hover:border-teal-700 hover:text-teal-900 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-stone-300 disabled:hover:text-stone-800"
            >
              <IconPencil className="h-4 w-4 shrink-0" />
              Edit
            </button>
            <button
              type="button"
              disabled={!selectedDatabase}
              onClick={() => {
                if (!selectedDatabase) return;
                setDeleteError(null);
                setDeleteTarget(selectedDatabase);
              }}
              className="flex flex-1 items-center justify-center gap-2 rounded-md border border-red-200 bg-white px-3 py-2 text-sm font-medium text-red-800 shadow-sm hover:border-red-300 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-red-200 disabled:hover:bg-white"
            >
              <IconTrash className="h-4 w-4 shrink-0" />
              Delete
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleBuildDictionary()}
            disabled={
              !selectedDatabase ||
              buildPending ||
              !selectedDatabase?.imported
            }
            title={
              selectedDatabase?.imported
                ? "Generate descriptions, refine them, then build embeddings"
                : selectedDatabase
                  ? "Import the schema before building the dictionary"
                  : undefined
            }
            className="flex w-full items-center justify-center gap-2 rounded-md bg-teal-800 px-3 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <IconHammer className="h-4 w-4 shrink-0" />
            {buildPending ? "Starting…" : "Build dictionary"}
          </button>
          {buildStatus &&
            buildStatus.databaseId === selectedDatabase?.id && (
              <p
                className={
                  buildStatus.tone === "ok"
                    ? "text-sm text-teal-800"
                    : "text-sm text-red-700"
                }
                role={buildStatus.tone === "ok" ? "status" : "alert"}
              >
                {buildStatus.text}
              </p>
            )}
          <button
            type="button"
            aria-expanded={chatOpen}
            disabled={!selectedDatabase}
            onClick={() => setChatOpen((open) => !open)}
            className="flex w-full items-center justify-center gap-2 rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 shadow-sm hover:border-teal-700 hover:text-teal-900 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-stone-300 disabled:hover:text-stone-800"
          >
            <IconChat className="h-4 w-4 shrink-0" />
            Chat
          </button>
        </section>
        <TableSidebar
          databaseId={selectedDatabase?.id ?? null}
          tables={tables}
          selectedId={selectedDatabase ? tableId : null}
          loading={tablesLoading}
          error={tablesError}
          imported={selectedDatabase?.imported ?? false}
          onRetry={() => setTablesRequest((value) => value + 1)}
        />
      </aside>
      <main className="px-6 py-8 lg:h-screen lg:overflow-y-auto lg:px-10">
        <TableDetails
          databaseName={selectedDatabase?.name ?? null}
          table={table}
          loading={tableLoading}
          error={tableError}
          onRetry={() => setTableRequest((value) => value + 1)}
        />
      </main>
    </div>
    {selectedDatabase && (
      <ChatPanel
        open={chatOpen}
        databaseId={selectedDatabase.id}
        databaseName={selectedDatabase.name}
        tables={tables}
        onClose={() => setChatOpen(false)}
      />
    )}
    {overlays}
    </>
  );
}

function iconClassName(className?: string) {
  return ["shrink-0", className].filter(Boolean).join(" ");
}

function IconPlus({ className }: { className?: string }) {
  return (
    <svg
      className={iconClassName(className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function IconPencil({ className }: { className?: string }) {
  return (
    <svg
      className={iconClassName(className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function IconTrash({ className }: { className?: string }) {
  return (
    <svg
      className={iconClassName(className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3 6h18M8 6V4h8v2M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

function IconHammer({ className }: { className?: string }) {
  return (
    <svg
      className={iconClassName(className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m15 12-8.5 8.5a2.12 2.12 0 1 1-3-3L12 9" />
      <path d="M17.64 15 22 10.64" />
      <path d="m20 8-1.5-1.5a2.12 2.12 0 0 0-3 0L9 13" />
    </svg>
  );
}

function IconChat({ className }: { className?: string }) {
  return (
    <svg
      className={iconClassName(className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function CenteredMessage({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="grid min-h-screen place-items-center px-6">
      <div className="max-w-md text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-stone-600">{message}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 text-sm text-teal-800 underline"
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<DictionaryPage />} />
        <Route path="/databases/:databaseId" element={<DictionaryPage />} />
        <Route
          path="/databases/:databaseId/tables/:tableId"
          element={<DictionaryPage />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
