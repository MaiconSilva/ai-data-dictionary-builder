import { useEffect, useState } from "react";

type Props = {
  ddl: string;
};

export function DdlViewer({ ddl }: Props) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    setCopyState("idle");
  }, [ddl]);

  useEffect(() => {
    if (copyState === "idle") {
      return;
    }
    const timeout = window.setTimeout(() => setCopyState("idle"), 1600);
    return () => window.clearTimeout(timeout);
  }, [copyState]);

  async function copyDdl() {
    try {
      await navigator.clipboard.writeText(ddl);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  const copyLabel =
    copyState === "copied"
      ? "Copied"
      : copyState === "failed"
        ? "Copy failed"
        : "Copy";

  return (
    <details className="rounded-lg border border-stone-200 bg-white">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-stone-800">
        View DDL
      </summary>
      <div className="border-t border-stone-200">
        <div className="flex justify-end px-3 py-2">
          <button
            type="button"
            onClick={() => void copyDdl()}
            className="rounded-md border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            {copyLabel}
          </button>
        </div>
        <pre className="overflow-x-auto bg-stone-950 px-4 py-4 text-xs leading-relaxed text-stone-100">
          <code>{ddl}</code>
        </pre>
      </div>
    </details>
  );
}
