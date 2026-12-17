import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { isAbortError, sendChat } from "../services/api.ts";
import type { ChatHistoryTurn, ChatResponse, TableSummary } from "../types/index.ts";

type Entry = {
  role: "user" | "assistant";
  content: string;
  type?: ChatResponse["type"];
  sql?: string;
  tables?: string[];
};

type Props = {
  open: boolean;
  databaseId: number;
  databaseName: string;
  tables: TableSummary[];
  onClose: () => void;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function historyFrom(entries: Entry[]): ChatHistoryTurn[] {
  return entries.slice(-10).map((entry) => ({
    role: entry.role,
    content:
      entry.role === "assistant"
        ? [
            entry.content,
            entry.sql ? `SQL:\n${entry.sql}` : "",
            entry.tables && entry.tables.length > 0
              ? `Tables: ${entry.tables.join(", ")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n\n")
        : entry.content,
  }));
}

export function ChatPanel({
  open,
  databaseId,
  databaseName,
  tables,
  onClose,
}: Props) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    generation.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setEntries([]);
    setDraft("");
    setPending(false);
    setError(null);
  }, [databaseId]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    inputRef.current?.focus();
  }, [open, databaseId]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }
    scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight });
  }, [entries, pending, error, open]);

  async function ask(text: string, prior: Entry[]) {
    const requestId = generation.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPending(true);
    setError(null);
    try {
      const response = await sendChat(
        databaseId,
        { message: text, history: historyFrom(prior) },
        controller.signal,
      );
      if (generation.current !== requestId) {
        return;
      }
      setEntries([
        ...prior,
        { role: "user", content: text },
        {
          role: "assistant",
          content: response.message,
          type: response.type,
          sql: response.sql,
          tables: response.tables ?? [],
        },
      ]);
    } catch (caught) {
      if (generation.current !== requestId || isAbortError(caught)) {
        return;
      }
      setEntries([...prior, { role: "user", content: text }]);
      setError(errorText(caught));
    } finally {
      if (generation.current === requestId) {
        setPending(false);
      }
    }
  }

  function submit() {
    const text = draft.trim();
    if (text === "" || pending) {
      return;
    }
    const prior = entries;
    setEntries([...prior, { role: "user", content: text }]);
    setDraft("");
    void ask(text, prior);
  }

  function retry() {
    const last = entries[entries.length - 1];
    if (!last || last.role !== "user" || pending) {
      return;
    }
    void ask(last.content, entries.slice(0, -1));
  }

  return (
    <aside
      aria-label={`Chat for ${databaseName}`}
      className={`${
        open ? "flex" : "hidden"
      } fixed inset-y-0 right-0 z-40 w-full flex-col border-l border-stone-200 bg-[#fffdf8] shadow-xl sm:w-[28rem]`}
    >
      <header className="flex items-start justify-between gap-3 border-b border-stone-200 px-4 py-4">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-stone-950">Chat</h2>
          <p className="mt-1 font-mono text-xs text-stone-500">{databaseName}</p>
          <p className="mt-1 text-xs text-stone-500">
            Answers use the data dictionary. Queries are not executed.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2 py-1 text-sm text-stone-600 hover:bg-stone-100"
        >
          Close
        </button>
      </header>

      <div ref={scrollerRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {entries.length === 0 && !pending && (
          <p className="text-sm text-stone-600">
            Ask about the tables, columns, or records in this database.
          </p>
        )}
        {entries.map((entry, index) =>
          entry.role === "user" ? (
            <p
              key={`${entry.role}-${index}`}
              className="ml-8 rounded-lg bg-teal-800 px-3 py-2 text-sm whitespace-pre-wrap text-white"
            >
              {entry.content}
            </p>
          ) : (
            <AssistantEntry
              key={`${entry.role}-${index}`}
              entry={entry}
              databaseId={databaseId}
              tables={tables}
              onOpenTable={onClose}
            />
          ),
        )}
        {pending && <p className="text-sm text-stone-500">Searching the dictionary…</p>}
        {error && (
          <div>
            <p className="text-sm text-red-700">{error}</p>
            <button
              type="button"
              onClick={retry}
              className="mt-2 text-sm text-teal-800 underline"
            >
              Retry
            </button>
          </div>
        )}
      </div>

      <form
        className="border-t border-stone-200 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="block">
          <span className="sr-only">Message</span>
          <textarea
            ref={inputRef}
            value={draft}
            rows={3}
            maxLength={4000}
            disabled={pending}
            placeholder="Ask a question"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            className="w-full resize-none rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 shadow-sm outline-none focus:border-teal-700 focus:ring-2 focus:ring-teal-700/20 disabled:bg-stone-50"
          />
        </label>
        <div className="mt-2 flex justify-end">
          <button
            type="submit"
            disabled={pending || draft.trim() === ""}
            className="rounded-md bg-teal-800 px-3 py-2 text-sm font-medium text-white hover:bg-teal-900 disabled:cursor-not-allowed disabled:bg-stone-300"
          >
            Send
          </button>
        </div>
      </form>
    </aside>
  );
}

function AssistantEntry({
  entry,
  databaseId,
  tables,
  onOpenTable,
}: {
  entry: Entry;
  databaseId: number;
  tables: TableSummary[];
  onOpenTable: () => void;
}) {
  const known = new Map(tables.map((table) => [table.name.toLowerCase(), table]));
  return (
    <div className="mr-6 rounded-lg border border-stone-200 bg-white px-3 py-3">
      {entry.type === "clarification" && (
        <p className="mb-2 text-xs font-medium tracking-wide text-stone-500 uppercase">
          Clarification
        </p>
      )}
      <p className="text-sm whitespace-pre-wrap text-stone-800">{entry.content}</p>
      {entry.sql && <SqlBlock sql={entry.sql} />}
      {entry.tables && entry.tables.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2">
          {entry.tables.map((name) => {
            const table = known.get(name.toLowerCase());
            return (
              <li key={name}>
                {table ? (
                  <Link
                    to={`/databases/${databaseId}/tables/${table.id}`}
                    onClick={onOpenTable}
                    className="inline-flex items-center gap-1 rounded-full border border-stone-300 bg-white px-3 py-1 font-mono text-xs text-stone-800 hover:border-teal-700 hover:text-teal-900"
                  >
                    {table.name}
                    <span aria-hidden="true">↗</span>
                  </Link>
                ) : (
                  <span className="inline-flex rounded-full border border-stone-300 px-3 py-1 font-mono text-xs text-stone-700">
                    {name}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SqlBlock({ sql }: { sql: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    setCopyState("idle");
  }, [sql]);

  useEffect(() => {
    if (copyState === "idle") {
      return;
    }
    const timeout = window.setTimeout(() => setCopyState("idle"), 1600);
    return () => window.clearTimeout(timeout);
  }, [copyState]);

  async function copySql() {
    try {
      await navigator.clipboard.writeText(sql);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  const copyLabel =
    copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy";

  return (
    <div className="mt-3 overflow-hidden rounded-md border border-stone-800 bg-stone-950">
      <div className="flex justify-end px-2 py-2">
        <button
          type="button"
          onClick={() => void copySql()}
          className="rounded-md border border-stone-600 px-2.5 py-1 text-xs font-medium text-stone-100 hover:bg-stone-800"
        >
          {copyLabel}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 pb-3 text-xs leading-relaxed text-stone-100">
        <code>{sql}</code>
      </pre>
    </div>
  );
}
