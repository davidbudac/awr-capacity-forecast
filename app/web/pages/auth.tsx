import { useState, type ReactNode } from "react";
import { api, useAction } from "../lib/api.ts";
import { Button, Notice, TextField } from "../ui/kit.tsx";
import { Mark } from "../ui/mark.tsx";

/** A line that meets its limit: what the whole product is about, drawn once. */
function Picture() {
  const past = Array.from({ length: 34 }, (_, i) => `${i * 14},${430 - i * 5.4 - 13 * Math.sin(i * 1.05) - (i % 7 === 0 ? 7 : 0)}`).join(" ");
  return (
    <svg className="picture" viewBox="0 0 860 620" preserveAspectRatio="xMaxYMid slice" aria-hidden>
      <rect className="warn" x="585" width="125" height="620" /><rect className="crit" x="710" width="150" height="620" />
      <line className="limit" x1="0" x2="860" y1="131" y2="131" />
      <path className="band" d="M462 252 L710 131 L860 131 L860 131 L826 131 Z" />
      <polyline className="past" points={past} />
      <line className="ahead" x1="462" y1="251" x2="765" y2="131" />
      <circle className="hit" cx="765" cy="131" r="6" />
    </svg>
  );
}

function Frame({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  return (
    <main className="auth">
      <div className="form"><div className="brand"><Mark />AWR Capacity</div><div><h1>{title}</h1><p className="soft">{about}</p></div>{children}</div>
      <Picture />
    </main>
  );
}

export function Login() {
  const [f, setF] = useState({ username: "", password: "" });
  const go = useAction(() => api("POST", "/login", f), { quiet: true, refresh: [["session"]] });
  return (
    <Frame title="Sign in" about="Capacity control center">
      <form className="fields" onSubmit={(e) => { e.preventDefault(); go.mutate(undefined); }}>
        <TextField label="User" value={f.username} onValue={(username) => setF({ ...f, username })} autoComplete="username" autoCapitalize="none" autoFocus required />
        <TextField label="Password" type="password" value={f.password} onValue={(password) => setF({ ...f, password })} autoComplete="current-password" required />
        {go.error && <Notice tone="crit">{go.error.message}</Notice>}
        <Button type="submit" kind="primary" busy={go.isPending}>Sign in</Button>
      </form>
    </Frame>
  );
}

export function Setup({ asksCode }: { asksCode: boolean }) {
  const [f, setF] = useState({ username: "admin", password: "", again: "", code: "" });
  const go = useAction(() => api("POST", "/setup", { username: f.username, password: f.password, code: f.code }), { quiet: true, refresh: [["session"]] });
  const wrong = f.again !== "" && f.again !== f.password ? "The two passwords differ" : null;
  return (
    <Frame title="Create the administrator" about="This server is new. The first account can add the others.">
      <form className="fields" onSubmit={(e) => { e.preventDefault(); if (!wrong) go.mutate(undefined); }}>
        <TextField label="User" value={f.username} onValue={(username) => setF({ ...f, username })} autoComplete="username" autoCapitalize="none" required />
        <TextField label="Password" type="password" minLength={10} value={f.password} onValue={(password) => setF({ ...f, password })} autoComplete="new-password" autoFocus required help="At least 10 characters" />
        <TextField label="Password again" type="password" value={f.again} onValue={(again) => setF({ ...f, again })} autoComplete="new-password" required error={wrong} />
        {asksCode && <TextField label="Setup code" mono value={f.code} onValue={(code) => setF({ ...f, code })} autoComplete="off" required help="The server printed it in its log when it started" />}
        {go.error && <Notice tone="crit">{go.error.message}</Notice>}
        <Button type="submit" kind="primary" busy={go.isPending} disabled={wrong !== null}>Create and sign in</Button>
      </form>
    </Frame>
  );
}
