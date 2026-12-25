import oracledb, { type BindParameters } from "oracledb";
import type { Session } from "./gateway.ts";
import { notFound } from "../errors.ts";

/** Writes to the repository: the operator tables and the suite's own packages. Input is validated at the route. */

const n = (v: number | null) => ({ val: v, type: oracledb.NUMBER });
const s = (v: string | null) => ({ val: v, type: oracledb.STRING });
const flag = (v: boolean) => (v ? "Y" : "N");

async function call(sess: Session, plsql: string, binds: Record<string, unknown> = {}): Promise<string[]> {
  return (await sess.call(`BEGIN ${plsql} END;`, binds as BindParameters)).output;
}

// ---- alerts ---------------------------------------------------------------

export async function ackAlert(sess: Session, a: { key: string; days: number | null; note: string | null; by: string }): Promise<void> {
  await call(sess, "cap_results.ack(p_key => :k, p_until => SYSDATE + :days, p_note => :note, p_by => :by);",
    { k: a.key, days: n(a.days), note: s(a.note), by: a.by.slice(0, 60) });
  await sess.commit();
}
export async function unackAlert(sess: Session, key: string): Promise<void> {
  await call(sess, "cap_results.unack(:k);", { k: key });
  await sess.commit();
}

// ---- operator tables ------------------------------------------------------

export interface TablespaceOverride {
  dbid: number; con_dbid: number; tablespace_name: string; limit_bytes: number | null; exclude: boolean; note: string | null;
  dtf_warn: number | null; dtf_crit: number | null; nearfull_warn_pct: number | null; nearfull_crit_pct: number | null;
}
export async function saveOverride(sess: Session, o: TablespaceOverride): Promise<void> {
  await sess.exec(
    `MERGE INTO cap_tbspc_override t
     USING (SELECT :dbid AS dbid, :con AS con_dbid, :ts AS tablespace_name FROM dual) k
     ON (t.dbid = k.dbid AND t.con_dbid = k.con_dbid AND t.tablespace_name = k.tablespace_name)
     WHEN MATCHED THEN UPDATE SET limit_bytes = :lim, exclude_flag = :ex, note = :note, dtf_warn = :dw, dtf_crit = :dc, nearfull_warn_pct = :nw, nearfull_crit_pct = :nc
     WHEN NOT MATCHED THEN INSERT (dbid, con_dbid, tablespace_name, limit_bytes, exclude_flag, note, dtf_warn, dtf_crit, nearfull_warn_pct, nearfull_crit_pct)
       VALUES (k.dbid, k.con_dbid, k.tablespace_name, :lim, :ex, :note, :dw, :dc, :nw, :nc)`,
    { dbid: o.dbid, con: o.con_dbid, ts: o.tablespace_name.toUpperCase(), lim: n(o.limit_bytes), ex: flag(o.exclude), note: s(o.note), dw: n(o.dtf_warn), dc: n(o.dtf_crit), nw: n(o.nearfull_warn_pct), nc: n(o.nearfull_crit_pct) } as BindParameters);
  await sess.commit();
}
export async function deleteOverride(sess: Session, k: { dbid: number; con_dbid: number; tablespace_name: string }): Promise<boolean> {
  const r = await sess.exec("DELETE FROM cap_tbspc_override WHERE dbid = :dbid AND con_dbid = :con AND tablespace_name = :ts", { dbid: k.dbid, con: k.con_dbid, ts: k.tablespace_name });
  await sess.commit();
  return r.rowsAffected > 0;
}

export interface FamilyRule {
  dbid: number; con_dbid: number; name_regex: string; family_name: string | null; exclude: boolean; note: string | null;
}
export async function saveFamilyRule(sess: Session, f: FamilyRule): Promise<void> {
  await sess.exec(
    `MERGE INTO cap_tbspc_family t
     USING (SELECT :dbid AS dbid, :con AS con_dbid, :rx AS name_regex FROM dual) k
     ON (t.dbid = k.dbid AND t.con_dbid = k.con_dbid AND t.name_regex = k.name_regex)
     WHEN MATCHED THEN UPDATE SET family_name = :fam, exclude_flag = :ex, note = :note
     WHEN NOT MATCHED THEN INSERT (dbid, con_dbid, name_regex, family_name, exclude_flag, note) VALUES (k.dbid, k.con_dbid, k.name_regex, :fam, :ex, :note)`,
    { dbid: f.dbid, con: f.con_dbid, rx: f.name_regex, fam: s(f.family_name), ex: flag(f.exclude), note: s(f.note) } as BindParameters);
  await sess.commit();
}
export async function deleteFamilyRule(sess: Session, k: { dbid: number; con_dbid: number; name_regex: string }): Promise<boolean> {
  const r = await sess.exec("DELETE FROM cap_tbspc_family WHERE dbid = :dbid AND con_dbid = :con AND name_regex = :rx", { dbid: k.dbid, con: k.con_dbid, rx: k.name_regex });
  await sess.commit();
  return r.rowsAffected > 0;
}

/** One row per database: the suite names one shared disk per DBID, so saving replaces it. */
export async function saveDisk(sess: Session, d: { dbid: number; disk_name: string; free_gb: number | null; note: string | null }): Promise<void> {
  await sess.exec("DELETE FROM cap_disk_override WHERE dbid = :dbid", { dbid: d.dbid });
  await sess.exec("INSERT INTO cap_disk_override (dbid, disk_name, free_gb, set_at, note) VALUES (:dbid, :name, :free, SYSDATE, :note)",
    { dbid: d.dbid, name: d.disk_name, free: n(d.free_gb), note: s(d.note) } as BindParameters);
  await sess.commit();
}
export async function deleteDisk(sess: Session, dbid: number): Promise<boolean> {
  const r = await sess.exec("DELETE FROM cap_disk_override WHERE dbid = :dbid", { dbid });
  await sess.commit();
  return r.rowsAffected > 0;
}

// ---- targets --------------------------------------------------------------

export type NewTarget = { name: string } & (
  | { via: "login"; connect: string; user: string; password: string; globalName: string | null }
  | { via: "link"; dbLink: string }
);
export function addTarget(sess: Session, t: NewTarget): Promise<string[]> {
  return t.via === "login"
    ? call(sess, "cap_repo.add_target(p_name => :name, p_connect => :conn, p_user => :usr, p_password => :pw, p_global_name => :gn);",
        { name: t.name, conn: t.connect, usr: t.user, pw: t.password, gn: s(t.globalName) })
    : call(sess, "cap_repo.add_target(p_name => :name, p_db_link => :lnk);", { name: t.name, lnk: t.dbLink });
}

/** null when the target answers, else why not; and when its reader's password expires. */
export async function pingTarget(sess: Session, name: string): Promise<{ error: string | null; expires: string | null; ms: number }> {
  const t0 = performance.now();
  const r = (await sess.exec("BEGIN :err := cap_repo.ping(:name); :exp := TO_CHAR(cap_repo.reader_expiry(:name), 'YYYY-MM-DD\"T\"HH24:MI:SS'); END;", {
    name, err: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 4000 }, exp: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 30 },
  } as BindParameters)).out as { err: string | null; exp: string | null };
  return { error: r.err, expires: r.exp, ms: Math.round(performance.now() - t0) };
}

export const setTargetEnabled = (sess: Session, name: string, on: boolean) => call(sess, "cap_repo.set_enabled(:name, :en);", { name, en: flag(on) });
/** Through set_address: it tries the password on a second link first, so a wrong one leaves the working link alone. set_link_password replaces it at once. */
export async function setTargetPassword(sess: Session, name: string, password: string) {
  const target = await sess.one("SELECT connect_string FROM cap_target WHERE target_name = UPPER(:name)", { name });
  if (!target) throw notFound(`target ${name}`);
  return moveTarget(sess, name, String(target.connect_string ?? ""), password, null);
}
export const moveTarget = (sess: Session, name: string, connect: string, password: string, globalName: string | null) =>
  call(sess, "cap_repo.set_address(p_name => :name, p_connect => :conn, p_password => :pw, p_global_name => :gn);", { name, conn: connect, pw: password, gn: s(globalName) });
export const rewindTarget = (sess: Session, name: string, dbid: number, snapId: number) =>
  call(sess, "cap_repo.rewind(p_name => :name, p_dbid => :dbid, p_snap_id => :snap);", { name, dbid, snap: snapId });
export const removeTarget = (sess: Session, name: string, dbid: number | null) =>
  call(sess, "cap_repo.remove_target(p_name => :name, p_dbid => :dbid);", { name, dbid: n(dbid) });
