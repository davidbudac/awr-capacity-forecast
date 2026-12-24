import { ArrowDown, ArrowUp, Download } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useRepo } from "../lib/repo.tsx";
import { query, type DatasetName } from "../lib/api.ts";
import { cx, Menu, MenuItem, MenuTitle, Button } from "./kit.tsx";

export interface Col<T> {
  id: string;
  head: ReactNode;
  cell(r: T): ReactNode;
  /** Gives the column a sort. Nulls go last either way. */
  sort?(r: T): number | string | null | undefined;
  /** Numbers and dates of urgency usually start with the largest; the first click follows this. */
  first?: "asc" | "desc";
  num?: boolean;
  className?: string | undefined;
}

export function DataTable<T>({ rows, cols, rowKey, href, onRow, sorted, page = 100, foot, empty, selected }: {
  rows: readonly T[]; cols: readonly Col<T>[]; rowKey(r: T): string; href?: (r: T) => string; onRow?: (r: T) => void; sorted?: readonly [string, "asc" | "desc"]; page?: number; foot?: ReactNode; empty?: ReactNode; selected?: (r: T) => boolean;
}) {
  const [, go] = useLocation();
  const [by, setBy] = useState(sorted ?? null);
  const [shown, setShown] = useState(page);
  const list = useMemo(() => {
    const get = by && cols.find((c) => c.id === by[0])?.sort;
    if (!get) return rows;
    const sign = by[1] === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const [x, y] = [get(a) ?? null, get(b) ?? null];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return x === y ? 0 : (x < y ? -1 : 1) * sign;
    });
    // The column functions are new on every render; what they read is in rows.
  }, [rows, by]);
  const open = href ? (r: T) => go(href(r)) : onRow;
  if (rows.length === 0 && empty) return <>{empty}</>;
  return (
    <>
      <div className="scroll-x">
        <table className="table">
          <thead>
            <tr>
              {cols.map((c) => {
                const dir = by?.[0] === c.id ? by[1] : null;
                return (
                  <th key={c.id} className={cx(c.num && "num", c.className)} aria-sort={dir ? (dir === "asc" ? "ascending" : "descending") : undefined}>
                    {c.sort ? <button type="button" data-sorted={dir ?? undefined} onClick={() => setBy([c.id, dir ? (dir === "asc" ? "desc" : "asc") : (c.first ?? "asc")])}>{c.head}{dir === "asc" ? <ArrowUp /> : dir === "desc" ? <ArrowDown /> : null}</button> : c.head}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {list.slice(0, shown).map((r) => (
              <tr key={rowKey(r)} data-on={selected?.(r) || undefined} {...(open ? { className: "go", tabIndex: 0, onClick: () => open(r), onKeyDown: (e) => { if (e.key === "Enter" && e.target === e.currentTarget) open(r); } } : {})}>
                {cols.map((c) => <td key={c.id} className={cx(c.num && "num", c.className)}>{c.cell(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(foot || rows.length > shown) && (
        <div className="foot spread">
          <span>{foot}</span>
          {rows.length > shown && <button className="link nowrap" onClick={() => setShown(shown + 200)}>Show more, {rows.length - shown} left</button>}
        </div>
      )}
    </>
  );
}

/** A series and the place it lives in, in one cell: every fleet table starts with it. */
export function Named({ href, name, where }: { href: string; name: string; where: string }) {
  return <><Link href={href} onClick={(e) => e.stopPropagation()}>{name}</Link><span className="where">{where}</span></>;
}

/** The rows behind a page, as files. */
export function ExportMenu({ sets, filters = {} }: { sets: readonly (readonly [DatasetName, string])[]; filters?: Record<string, string | number> }) {
  const { connection, scope } = useRepo();
  if (!connection) return null;
  const save = (name: DatasetName, format: string) => { location.href = `/api/v1/connections/${connection.id}/data/${name}${query({ ...(scope !== null ? { dbid: scope } : {}), ...filters, format })}`; };
  return (
    <Menu trigger={<Button icon={<Download />}>Export</Button>}>
      {sets.map(([name, label]) => [
        sets.length > 1 && <MenuTitle key={name}>{label}</MenuTitle>,
        <MenuItem key={`${name} csv`} onSelect={() => save(name, "csv")}>CSV</MenuItem>,
        <MenuItem key={`${name} ndjson`} onSelect={() => save(name, "ndjson")}>NDJSON</MenuItem>,
      ])}
    </Menu>
  );
}

export function PageHead({ title, lead, actions, back }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  return <header className="page-head"><div>{back}<h1>{title}</h1>{lead && <p className="lead">{lead}</p>}</div>{actions && <div className="toolbar">{actions}</div>}</header>;
}

/** Pages in pages: the first one lives at the base address. */
export function Tabs({ label, at, base, tabs }: { label: string; at: string; base: string; tabs: readonly (readonly [string, string, (number | undefined)?])[] }) {
  return <nav className="tabs" aria-label={label}>{tabs.map(([k, name, count], i) => <Link key={k} href={i === 0 ? base : `${base}/${k}`} aria-current={k === at ? "page" : undefined}>{name}{count !== undefined && <span className="count">{count}</span>}</Link>)}</nav>;
}
