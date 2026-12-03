import { useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { text } from "./i18n";
import { useSession } from "./session";
import { Icon, TextButton } from "./ui";

export type AttentionItem = {
  key: string;
  tone?: "bad" | "warn";
  label: ReactNode;
  action?: ReactNode;
};

function readIgnored(key: string): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function Attention({ items, className = "" }: { items: AttentionItem[]; className?: string }) {
  const { login } = useSession();
  const key = `myinfra-attention-ignored:${login}`;
  const [stored, setStored] = useState(() => ({ key, values: readIgnored(key) }));
  const [showIgnored, setShowIgnored] = useState(false);
  const ignored = new Set(stored.key === key ? stored.values : readIgnored(key));
  const active = items.filter((item) => !ignored.has(item.key));
  const hidden = items.filter((item) => ignored.has(item.key));

  function setIgnored(next: Set<string>) {
    const values = [...next];
    setStored({ key, values });
    try {
      localStorage.setItem(key, JSON.stringify(values));
    } catch {
      // The choice still works for this page when browser storage is disabled.
    }
  }

  if (items.length === 0) return null;
  return (
    <details role="region" aria-label={text("overview.attention")} className={`rounded-md border border-line bg-surface ${className}`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[13px] text-muted [&::-webkit-details-marker]:hidden">
        <Icon icon={AlertTriangle} className={active.some((item) => item.tone === "bad") ? "text-bad" : active.length ? "text-warn" : "text-muted"} />
        <span>{text("overview.attention")}</span>
        <span className="rounded-full bg-status px-2 py-0.5 font-semibold text-ink" aria-label={`${active.length} ${text("overview.attention")}`}>{active.length}</span>
      </summary>
      <div className="border-t border-line px-3 py-2">
        {active.length > 0 ? (
          <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto">
            {active.map((item) => (
              <li key={item.key} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line py-2 last:border-b-0">
                <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${item.tone === "bad" ? "bg-bad" : "bg-warn"}`} aria-hidden />
                <div className="min-w-0 flex-[1_1_180px] break-words">{item.label}</div>
                <div className="flex flex-wrap items-center gap-3">
                  {item.action}
                  <TextButton type="button" onClick={() => setIgnored(new Set([...ignored, item.key]))}>{text("attention.ignore")}</TextButton>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="text-[13px] text-muted">{text("attention.none")}</p>}
        {hidden.length > 0 ? (
          <div className="mt-2 border-t border-line pt-2">
            <TextButton type="button" onClick={() => setShowIgnored((value) => !value)}>{text(showIgnored ? "attention.hideIgnored" : "attention.showIgnored", { count: hidden.length })}</TextButton>
            {showIgnored ? (
              <ul className="mt-2 flex flex-col gap-2">
                {hidden.map((item) => (
                  <li key={item.key} className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
                    <span className="min-w-0 break-words">{item.label}</span>
                    <TextButton type="button" onClick={() => { const next = new Set(ignored); next.delete(item.key); setIgnored(next); }}>{text("attention.restore")}</TextButton>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </details>
  );
}
