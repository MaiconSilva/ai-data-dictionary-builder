import { useEffect, useState, type ReactNode } from "react";
import {
  createDatabase,
  getDatabase,
  importDatabase,
  isAbortError,
  testConnection,
  testSavedConnection,
  updateDatabase,
  type DatabaseWriteInput,
} from "../services/api.ts";
import type { DatabaseConfig, SchemaImportResult } from "../types/index.ts";

type FormState = {
  name: string;
  host: string;
  port: string;
  schemaName: string;
  username: string;
  password: string;
};

type Identity = {
  host: string;
  port: number;
  schemaName: string;
  username: string;
};

type Status = {
  tone: "ok" | "error";
  text: string;
};

type Props = {
  mode: "create" | "edit";
  databaseId: number | null;
  onClose: () => void;
  onSaved: (database: { id: number; name: string }) => void;
  onImported: (id: number) => void;
};

const emptyForm: FormState = {
  name: "",
  host: "",
  port: "3306",
  schemaName: "",
  username: "",
  password: "",
};

const fieldClass =
  "w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 shadow-sm outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 disabled:bg-stone-100 disabled:text-stone-500";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function validate(form: FormState): string | null {
  if (!form.name.trim()) return "Display name is required.";
  if (!form.host.trim()) return "Host is required.";
  if (/[\s@/\\]/.test(form.host.trim()) || form.host.includes("://")) {
    return "Host is invalid.";
  }
  const port = Number(form.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return "Port must be an integer between 1 and 65535.";
  }
  if (!form.schemaName.trim()) return "Database name is required.";
  if (!form.username.trim()) return "Username is required.";
  if (/\s/.test(form.username.trim())) return "Username is invalid.";
  return null;
}

function importMessage(result: SchemaImportResult): string {
  const tables =
    result.tableCount === 1 ? "1 table" : `${result.tableCount} tables`;
  if (result.created) {
    return `Imported ${tables}.`;
  }
  return `Schema was already imported (${tables}). Existing descriptions were kept.`;
}

export function DatabaseFormModal({
  mode,
  databaseId,
  onClose,
  onSaved,
  onImported,
}: Props) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [savedId, setSavedId] = useState<number | null>(databaseId);
  const [hasPassword, setHasPassword] = useState(false);
  const [imported, setImported] = useState(false);
  const [locked, setLocked] = useState(false);
  const [identity, setIdentity] = useState<Identity>({
    host: "",
    port: 3306,
    schemaName: "",
    username: "",
  });
  const [ready, setReady] = useState(mode === "create");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<"test" | "save" | "discover" | null>(
    null,
  );
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && pending === null) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pending]);

  useEffect(() => {
    if (mode !== "edit" || databaseId === null) return;
    const controller = new AbortController();
    getDatabase(databaseId, controller.signal)
      .then((result) => {
        applyConfig(result.database, true);
        setReady(true);
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        setLoadError(errorMessage(error));
      });
    return () => controller.abort();
  }, [databaseId, mode]);

  function applyConfig(database: DatabaseConfig, fillForm: boolean) {
    setSavedId(database.id);
    setHasPassword(database.hasPassword);
    setImported(database.imported);
    setLocked(database.connectionLocked);
    setIdentity({
      host: database.host ?? "",
      port: database.port,
      schemaName: database.schemaName ?? "",
      username: database.username ?? "",
    });
    if (fillForm) {
      setForm({
        name: database.name,
        host: database.host ?? "",
        port: String(database.port),
        schemaName: database.schemaName ?? "",
        username: database.username ?? "",
        password: "",
      });
    } else {
      setForm((current) => ({
        ...current,
        name: database.name,
        host: database.host ?? "",
        port: String(database.port),
        schemaName: database.schemaName ?? "",
        username: database.username ?? "",
        password: "",
      }));
    }
  }

  function updateField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function identityMatches(): boolean {
    return (
      form.host.trim() === identity.host &&
      Number(form.port) === identity.port &&
      form.schemaName.trim() === identity.schemaName &&
      form.username.trim() === identity.username
    );
  }

  function writeBody(): DatabaseWriteInput {
    const body: DatabaseWriteInput = {
      name: form.name.trim(),
      host: form.host.trim(),
      port: Number(form.port),
      schemaName: form.schemaName.trim(),
      username: form.username.trim(),
    };
    const includePassword = savedId === null || form.password.length > 0;
    if (includePassword) {
      body.password = form.password;
    }
    return body;
  }

  async function save(): Promise<DatabaseConfig> {
    const body = writeBody();
    const result =
      savedId === null
        ? await createDatabase(body)
        : await updateDatabase(savedId, body);
    applyConfig(result.database, false);
    onSaved({ id: result.database.id, name: result.database.name });
    return result.database;
  }

  async function onTest() {
    const problem = validate(form);
    if (problem) {
      setStatus({ tone: "error", text: problem });
      return;
    }
    const useSaved =
      savedId !== null &&
      hasPassword &&
      form.password.length === 0 &&
      identityMatches();
    if (!useSaved && form.password.length === 0 && hasPassword && savedId !== null) {
      setStatus({
        tone: "error",
        text: "Enter the password to test this connection.",
      });
      return;
    }

    setPending("test");
    setStatus(null);
    try {
      if (useSaved && savedId !== null) {
        await testSavedConnection(savedId);
      } else {
        await testConnection({
          host: form.host.trim(),
          port: Number(form.port),
          schemaName: form.schemaName.trim(),
          username: form.username.trim(),
          password: form.password,
        });
      }
      setStatus({ tone: "ok", text: "Connection successful." });
    } catch (error) {
      setStatus({ tone: "error", text: errorMessage(error) });
    } finally {
      setPending(null);
    }
  }

  async function onSave(event?: { preventDefault: () => void }) {
    event?.preventDefault();
    const problem = validate(form);
    if (problem) {
      setStatus({ tone: "error", text: problem });
      return;
    }
    setPending("save");
    setStatus(null);
    try {
      await save();
      setStatus({ tone: "ok", text: "Database saved." });
    } catch (error) {
      setStatus({ tone: "error", text: errorMessage(error) });
    } finally {
      setPending(null);
    }
  }

  async function onDiscover() {
    const problem = validate(form);
    if (problem) {
      setStatus({ tone: "error", text: problem });
      return;
    }
    setPending("discover");
    setStatus(null);
    let database: DatabaseConfig;
    try {
      database = await save();
    } catch (error) {
      setStatus({ tone: "error", text: errorMessage(error) });
      setPending(null);
      return;
    }

    try {
      const result = await importDatabase(database.id);
      if (result.tableCount > 0) {
        setImported(true);
        setLocked(true);
      }
      onImported(database.id);
      setStatus({ tone: "ok", text: importMessage(result) });
    } catch (error) {
      setStatus({
        tone: "error",
        text: `Saved the database, but schema discovery failed. ${errorMessage(error)}`,
      });
    } finally {
      setPending(null);
    }
  }

  const title = savedId === null ? "Add database" : "Edit database";
  const busy = pending !== null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-stone-950/40 px-4 py-6"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="database-form-title"
        className="w-full max-w-lg rounded-xl border border-stone-200 bg-[#fffdf8] p-6 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <h2 id="database-form-title" className="text-xl font-semibold tracking-tight">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            disabled={busy}
            className="rounded-md px-2 text-xl leading-none text-stone-500 hover:text-stone-800 disabled:opacity-60"
          >
            ×
          </button>
        </div>

        {!ready && !loadError && (
          <p className="text-sm text-stone-500">Loading connection settings…</p>
        )}
        {loadError && (
          <p className="text-sm text-red-700" role="alert">
            {loadError}
          </p>
        )}

        {ready && (
          <form
            className="space-y-4"
            onSubmit={(event) => void onSave(event)}
            autoComplete="off"
          >
            <Field label="Display name" htmlFor="database-name">
              <input
                id="database-name"
                className={fieldClass}
                value={form.name}
                onChange={(event) => updateField("name", event.target.value)}
                autoFocus
                required
              />
            </Field>
            <Field label="Host" htmlFor="database-host">
              <input
                id="database-host"
                className={fieldClass}
                value={form.host}
                onChange={(event) => updateField("host", event.target.value)}
                placeholder="127.0.0.1"
                disabled={locked}
                spellCheck={false}
                required
              />
            </Field>
            <Field label="Port" htmlFor="database-port">
              <input
                id="database-port"
                className={fieldClass}
                value={form.port}
                onChange={(event) => updateField("port", event.target.value)}
                inputMode="numeric"
                disabled={locked}
                required
              />
            </Field>
            <Field label="Database name" htmlFor="database-schema">
              <input
                id="database-schema"
                className={fieldClass}
                value={form.schemaName}
                onChange={(event) => updateField("schemaName", event.target.value)}
                disabled={locked}
                spellCheck={false}
                required
              />
            </Field>
            {locked && (
              <p className="text-sm text-stone-500">
                Host, port, and database name cannot be changed after the schema
                has been imported.
              </p>
            )}
            {!locked && imported && (
              <p className="text-sm text-stone-600">
                This database already has imported tables. Test the connection
                before saving. Host, port, and database name cannot be changed
                afterward.
              </p>
            )}
            <Field label="Username" htmlFor="database-username">
              <input
                id="database-username"
                className={fieldClass}
                value={form.username}
                onChange={(event) => updateField("username", event.target.value)}
                spellCheck={false}
                autoComplete="off"
                required
              />
            </Field>
            <Field label="Password" htmlFor="database-password">
              <input
                id="database-password"
                className={fieldClass}
                type="password"
                value={form.password}
                onChange={(event) => updateField("password", event.target.value)}
                autoComplete="new-password"
              />
              {hasPassword && (
                <span className="mt-1 block text-xs text-stone-500">
                  Leave blank to keep the current password.
                </span>
              )}
            </Field>

            {status && (
              <p
                className={
                  status.tone === "ok"
                    ? "text-sm text-teal-800"
                    : "text-sm text-red-700"
                }
                role={status.tone === "ok" ? "status" : "alert"}
              >
                {status.text}
              </p>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void onTest()}
                disabled={busy}
                className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-60"
              >
                {pending === "test" ? "Testing…" : "Test connection"}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-md bg-teal-800 px-3 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:opacity-60"
              >
                {pending === "save" ? "Saving…" : "Save database"}
              </button>
              <button
                type="button"
                onClick={() => void onDiscover()}
                disabled={busy}
                className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-60"
              >
                {pending === "discover" ? "Importing…" : "Schema discovery"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <label className="block" htmlFor={htmlFor}>
      <span className="mb-1.5 block text-xs font-medium tracking-wide text-stone-500 uppercase">
        {label}
      </span>
      {children}
    </label>
  );
}
