import type { ReactNode } from "react";
import { DAY_NAMES, type When } from "../lib/when.ts";
import { cx, Field, Segmented, SelectField, TextField } from "./kit.tsx";

const two = (n: number) => String(n).padStart(2, "0");
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** Picks a repeating time. `text` turns a choice into the raw syntax, so "Custom" starts from what was picked. */
export function WhenField({ value, onChange, text, syntax, preview }: { value: When; onChange(w: When): void; text(w: When): string; syntax: string; preview: ReactNode }) {
  const [hour, minute] = value.every === "custom" ? [7, 0] : value.every === "hour" ? [7, value.minute] : [value.hour, value.minute];
  const pick = (every: When["every"]) => onChange(
    every === "hour" ? { every, minute } : every === "day" ? { every, hour, minute } : every === "week" ? { every, days: [1, 2, 3, 4, 5], hour, minute } : every === "month" ? { every, date: 1, hour, minute } : { every, text: text(value) },
  );
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="field"><span className="label">When</span><div><Segmented label="How often" value={value.every} onChange={pick} options={[["hour", "Hourly"], ["day", "Daily"], ["week", "Weekly"], ["month", "Monthly"], ["custom", "Custom"]]} /></div></div>
      {value.every === "week" && <div className="days" role="group" aria-label="Days">{WEEK.map((d) => <button key={d} type="button" aria-pressed={value.days.includes(d)} aria-label={DAY_NAMES[d]} onClick={() => { const days = value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d]; if (days.length) onChange({ ...value, days }); }}>{DAY_NAMES[d]!.slice(0, 2)}</button>)}</div>}
      {value.every === "custom" ? <TextField label="Expression" mono value={value.text} onValue={(t) => onChange({ every: "custom", text: t })} help={syntax} /> : (
        <div className={cx("pair")}>
          {value.every === "month" && <SelectField label="Day" value={String(value.date)} onValue={(d) => onChange({ ...value, date: Number(d) })} options={Array.from({ length: 28 }, (_, i) => [String(i + 1), String(i + 1)] as const)} />}
          {value.every === "hour" ? <TextField label="Minutes past the hour" type="number" min={0} max={59} value={String(value.minute)} onValue={(m) => onChange({ ...value, minute: Math.min(59, Math.max(0, Math.trunc(Number(m)) || 0)) })} />
            : <Field label="Time">{(id) => <input id={id} type="time" className="input" value={`${two(value.hour)}:${two(value.minute)}`} onChange={(e) => { const [h, m] = e.target.value.split(":").map(Number); if (h !== undefined && m !== undefined && !Number.isNaN(h + m)) onChange({ ...value, hour: h, minute: m }); }} />}</Field>}
        </div>
      )}
      {preview}
    </div>
  );
}
