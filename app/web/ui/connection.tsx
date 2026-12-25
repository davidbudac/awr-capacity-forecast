import { useState } from "react";
import type { ConnectionInfo, RepositoryStatus } from "../../shared/domain.ts";
import { api, useAction } from "../lib/api.ts";
import { Button, Check, FormDialog, Notice, TextField } from "./kit.tsx";

/** Says what a probe found, good or bad. */
export function ProbeResult({ s }: { s: RepositoryStatus }) {
  if (!s.reachable) return <Notice tone="crit">{s.error}</Notice>;
  return (
    <Notice {...(s.installed ? {} : { tone: "warn" as const })}>
      Connected to {[s.containerName, s.dbName].filter(Boolean).join(" in ")}, Oracle {s.dbVersion}, in {s.latencyMs} ms.{" "}
      {s.installed ? `Suite ${s.suiteVersion} is installed in ${s.schema}${s.deployMode === "fixture" ? ", with test data" : ""}.` : `${s.schema} holds no suite yet. Save this, then install it from here.`}
    </Notice>
  );
}

export function useConnectionForm(connection?: ConnectionInfo) {
  const [f, setF] = useState({ name: connection?.name ?? "", connectString: connection?.connectString ?? "", username: connection?.username ?? "", password: "", schema: connection?.schema ?? "", readOnly: connection?.readOnly ?? false });
  const body = { name: f.name.trim() || "Repository", connectString: f.connectString, username: f.username, ...(f.password ? { password: f.password } : {}), schema: f.schema.trim() || null, readOnly: f.readOnly };
  const probe = useAction(() => api<RepositoryStatus>("POST", "/connections/test", { ...body, ...(connection ? { id: connection.id } : {}) }), { quiet: true });
  const fields = (
    <>
      <TextField label="Name" value={f.name} onValue={(name) => setF({ ...f, name })} placeholder="Repository" maxLength={60} help="How this repository is called here" />
      <TextField label="Address" mono required value={f.connectString} onValue={(connectString) => setF({ ...f, connectString })} placeholder="//dbhost.example.com:1521/pdb1.example.com" help="Easy Connect, or a full descriptor. No Oracle client is needed." />
      <div className="pair">
        <TextField label="User" mono required value={f.username} onValue={(username) => setF({ ...f, username })} placeholder="AWRCAP" autoComplete="off" />
        <TextField label="Password" type="password" required={!connection?.hasPassword} value={f.password} onValue={(password) => setF({ ...f, password })} placeholder={connection?.hasPassword ? "Unchanged" : ""} autoComplete="new-password" />
      </div>
      <details className="more"><summary>More</summary><div className="fields">
        <TextField label="Schema" mono value={f.schema} onValue={(schema) => setF({ ...f, schema })} placeholder="the user's own" help="Where the suite is installed, if not in this user's schema" />
        <Check checked={f.readOnly} onChange={(readOnly) => setF({ ...f, readOnly })} help="Reports and pages work. Nothing is collected, trained, acknowledged or changed.">Read-only from here</Check>
      </div></details>
      {probe.error && <Notice tone="crit">{probe.error.message}</Notice>}
      {probe.data && <ProbeResult s={probe.data} />}
    </>
  );
  return { body, probe, fields, ready: f.connectString.trim() !== "" && f.username.trim() !== "" };
}

export function ConnectionDialog({ connection, onClose }: { connection?: ConnectionInfo | undefined; onClose(): void }) {
  const form = useConnectionForm(connection);
  const save = useAction(() => (connection ? api<ConnectionInfo>("PUT", `/connections/${connection.id}`, form.body) : api<ConnectionInfo>("POST", "/connections", form.body)), { quiet: true, refresh: [["connections"], ["c"]], done: connection ? "Connection saved" : "Connection added", onSuccess: onClose });
  return (
    <FormDialog title={connection ? `Edit ${connection.name}` : "Add a repository"} about="Connect as the owner of the suite. The password is kept encrypted on this server." submit={connection ? "Save" : "Add"} busy={save.isPending} error={save.error?.message} disabled={!form.ready} onSubmit={() => save.mutate(undefined)} onClose={onClose}
      left={<Button busy={form.probe.isPending} disabled={!form.ready} onClick={() => form.probe.mutate(undefined)}>Test</Button>}>
      {form.fields}
    </FormDialog>
  );
}
