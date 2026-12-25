import { CircleAlert, CircleCheck, X } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";

interface Toast {
  id: number;
  tone: "done" | "failed" | "crit" | "warn";
  text: string;
  action?: { label: string; run(): void } | undefined;
}

let toasts: Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
const set = (t: Toast[]) => {
  toasts = t;
  for (const l of listeners) l();
};
const drop = (id: number) => set(toasts.filter((t) => t.id !== id));

function show(tone: Toast["tone"], text: string, action?: Toast["action"]) {
  const id = next++;
  set([...toasts.filter((t) => t.text !== text), { id, tone, text, action }].slice(-4));
  setTimeout(() => drop(id), tone === "done" ? 4000 : 10_000);
}

export const toast = {
  done: (text: string, action?: Toast["action"]) => show("done", text, action),
  failed: (text: string) => show("failed", text),
  alert: (tone: "crit" | "warn", text: string, action?: Toast["action"]) => show(tone, text, action),
};

const ICON: Record<Toast["tone"], ReactNode> = {
  done: <CircleCheck color="var(--ok)" />, failed: <CircleAlert color="var(--crit)" />, crit: <CircleAlert color="var(--crit)" />, warn: <CircleAlert color="var(--warn)" />,
};

export function Toasts() {
  const list = useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="toast">
          {ICON[t.tone]}
          <div className="grow">
            {t.text}
            {t.action && <div><button className="link strong" onClick={() => { t.action!.run(); drop(t.id); }}>{t.action.label}</button></div>}
          </div>
          <button className="btn quiet icon small" aria-label="Dismiss" onClick={() => drop(t.id)}><X /></button>
        </div>
      ))}
    </div>
  );
}
