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
        <div className="mb-6">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <DatabaseSelector
                databases={databases ?? []}
                selectedId={selectedDatabase?.id ?? null}
                onSelect={(id) => navigate(`/databases/${id}`)}
              />
            </div>
            <button
              type="button"
              aria-expanded={chatOpen}
              onClick={() => setChatOpen((open) => !open)}
              className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 shadow-sm hover:border-teal-700 hover:text-teal-900"
            >
              Chat
            </button>
          </div>
          <div className="mt-2 flex gap-3">
            <button
              type="button"
              onClick={() => setForm({ mode: "create" })}
              className="text-sm text-teal-800 hover:underline"
            >
              Add database
            </button>
            {selectedDatabase && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setForm({ mode: "edit", id: selectedDatabase.id })
                  }
                  className="text-sm text-teal-800 hover:underline"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTarget(selectedDatabase);
                  }}
                  className="text-sm text-red-800 hover:underline"
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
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
