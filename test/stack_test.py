#!/usr/bin/env python3
"""test/stack_test.py -- offline test of dev/stack.py: how a poll's facts
become states, and which operations a key proposes. No docker, virsh or ssh."""
import importlib.util
import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("stack", root / "dev/stack.py")
stack = importlib.util.module_from_spec(spec)
sys.modules["stack"] = stack
spec.loader.exec_module(stack)
State = stack.State

CONFIG = {
    "vm": {"domains": ["one", "two"]},
    "database": {"ssh": "ssh -p 22 oracle@dbhost", "sid": "cdb1", "pdb": "PDB1", "start": "up", "stop": "down"},
    "elk": {"project": "elk"},
    "filebeat": {"dir": "/fb"},
    "export": {"dir": "~/suite", "schemas": ["A", "B"]},
}
parts = stack.catalog(CONFIG, {}, {}, "127.0.0.1")
by_id = {p.id: p for p in parts}
count = 0


def check(got, want, name):
    global count
    count += 1
    if got != want:
        sys.exit(f"FAIL {name}: got {got!r}, want {want!r}")


def ids(steps):
    return [(verb, p.id) for verb, p in steps]


def facts(**kw):
    host = {"boot": "running", "pmon": "1", "role": "PRIMARY", "mode": "READ WRITE", "pdb": "READ WRITE",
            "filebeat": "7", "shipping": "1"}
    f = stack.Facts(domains={"one": "running", "two": "running"}, host=host)
    for p in parts:
        if isinstance(p, stack.Container):
            f.containers[(p.project, p.service)] = {"State": "running", "Status": "Up 1 hour", "Names": p.id}
            f.http[p.probe] = 200
    for k, v in kw.items():
        setattr(f, k, v)
    return f


def container(id, state, status):
    f = facts()
    f.containers[(by_id[id].project, id)] = {"State": state, "Status": status, "Names": id}
    return by_id[id].read(f).state


def state(id, **kw):
    return by_id[id].read(facts(**kw)).state


for p in parts:
    check(p.read(facts()).state, State.UP, f"{p.id} up")
check([p.id for p in stack.catalog({}, {}, {}, "127.0.0.1")], ["ords", "grafana", "control-center"], "no dev/stack.toml")

check(container("grafana", "exited", "Exited (0) 1 day ago"), State.DOWN, "exited container")
check(container("grafana", "restarting", "Restarting (1)"), State.FAULT, "crash loop")
check(container("grafana", "running", "Up 1 hour (unhealthy)"), State.FAULT, "unhealthy container")
check(state("grafana", containers={}), State.DOWN, "no container")
check(state("grafana", docker_error="no daemon"), State.UNKNOWN, "docker does not answer")
check(state("grafana", http={}), State.STARTING, "container without an answer")
check(state("ords", http={by_id["ords"].probe: 401}), State.UP, "ORDS asks for a token")
check(state("ords", http={by_id["ords"].probe: 404}), State.PARTIAL, "ORDS without the module")
check(state("ords", http={by_id["ords"].probe: 503}), State.STARTING, "ORDS without its database")

check(state("vm", domains={"one": "running", "two": "shut off"}), State.PARTIAL, "one VM off")
check(state("vm", domains={"one": "shut off", "two": "running"}), State.FAULT, "database VM off")
check(state("vm", domains={"one": "shut off", "two": "shut off"}), State.DOWN, "both VMs off")
check(state("vm", host=None), State.STARTING, "VM without ssh")

check(state("db", host=None), State.DOWN, "host off")
check(state("db", host={"boot": "starting"}), State.STARTING, "host boots")
check(state("db", host={"boot": "running"}), State.DOWN, "no instance")
check(state("db", host={"pmon": "1", "dberror": "ORA-01507"}), State.STARTING, "instance not mounted")
check(state("db", host={"pmon": "1", "role": "PRIMARY", "mode": "READ WRITE", "pdb": "MOUNTED"}), State.PARTIAL, "PDB closed")
check(state("db", host={"pmon": "1", "role": "PHYSICAL STANDBY", "mode": "MOUNTED", "pdb": "MOUNTED"}), State.FAULT, "switched over")
check(stack.parse_host("boot=degraded\nfilebeat=\npmon=1\nERROR:\nORA-01507: database not mounted\n"),
      {"boot": "degraded", "filebeat": "", "pmon": "1", "dberror": "ORA-01507: database not mounted"}, "host output")


def readings(**down):
    return {p.id: stack.Reading(down.get(p.id.replace("-", "_"), State.UP)) for p in parts}


off = readings(**{p.id.replace("-", "_"): State.DOWN for p in parts})
grafana = by_id["grafana"]
plan = stack.propose("start", parts, off, grafana)
check(ids(plan.steps), [("start", i) for i in ("vm", "db", "ords", "grafana")], "start brings what it needs, in order")
check(plan.warnings, ("starts Database VMs, Oracle cdb1, ORDS first",), "start names what comes along")
check(ids(stack.propose("start", parts, readings(vm=State.PARTIAL, grafana=State.DOWN), grafana).steps),
      [("start", "grafana")], "a partly running need is good enough")
check(ids(stack.propose("start", parts, readings(vm=State.PARTIAL), by_id["vm"]).steps), [("start", "vm")], "start completes a partial part")
check(stack.propose("start", parts, readings()), "Everything is up", "nothing to start")
check(len(stack.propose("start", parts, off).steps), len(parts), "start everything")

stop = stack.propose("stop", parts, readings(), by_id["db"])
check(ids(stop.steps), [("stop", "db")], "stop stops one part")
check(stop.warnings, ("Oracle cdb1 is shared: other projects on this machine use it",
                      "ORDS, Grafana, Control center need it and will fail meanwhile"), "stop names who fails")
check(ids(stack.propose("stop", parts, readings()).steps),
      [("stop", i) for i in ("control-center", "grafana", "ords")], "stop ours leaves the shared parts")
check(bool(stack.propose("stop", parts, readings(), grafana).warnings), True, "every stop asks")
check(ids(stack.propose("restart", parts, readings(grafana=State.DOWN), grafana).steps), [("start", "grafana")], "restart of a stopped part")
check(ids(stack.propose("restart", parts, readings(), grafana).steps), [("stop", "grafana"), ("start", "grafana")], "restart")
check(len(by_id["filebeat"].extras["e"].commands), 2, "one export per schema")

f = facts(domains={"one": "shut off", "two": "running"})
check([c.argv[3:] for c in by_id["vm"].start(f)], [("start", "one")], "start only the VMs that are off")
check([c.argv[3:] for c in by_id["vm"].stop(facts())], [("shutdown", "two"), ("shutdown", "one")], "VMs stop in reverse")
check(by_id["db"].remote("x").argv[-2:], ("oracle@dbhost", "bash -s"), "remote script goes through stdin")

monitor = stack.Monitor(parts)
slow = stack.Reading(State.STARTING, "no answer")
check(monitor._judge(grafana, slow).state, State.STARTING, "starting at first")
monitor._starting_since["grafana"] = time.monotonic() - grafana.grace - 1
check(monitor._judge(grafana, slow).state, State.FAULT, "starting for too long is a fault")


class FakeMonitor:
    def __init__(self):
        self.facts, self.readings, self.busy = None, {}, False

    def fresh(self):
        pass

    kick = fresh


def operate(commands, cancel_after=None):
    lines = []
    fake = stack.Part(id="p", name="P", what="", extras={"e": stack.Action("act", commands)})
    operator = stack.Operator(FakeMonitor(), lines.append)
    operator.submit("act", (("e", fake),))
    if cancel_after is not None:
        threading.Timer(cancel_after, operator.cancel).start()
    return operator.wait(), "\n".join(lines)


ok, text = operate((stack.sh("bash", "-s", stdin="printf '\\033[31mred\\033[0m\\n'"),))
check((ok, "\nred\n" in text), (True, True), "output arrives without colour codes")
ok, text = operate((stack.sh("false"), stack.sh("echo", "never")))
check((ok, "FAILED" in text, "never" in text), (False, True, False), "a failed command ends the operation")
began = time.monotonic()
ok, text = operate((stack.sh("sleep", "30"),), cancel_after=0.3)
check((ok, "cancelled" in text, time.monotonic() - began < 5), (False, True, True), "cancel ends the command")

pager = stack.Pager("t", [str(i) for i in range(100)])
pager.key(stack.curses.KEY_UP, 10)
check(pager.top, 89, "scrolling up leaves the end")
pager.key(stack.curses.KEY_END, 10)
check(pager.top, None, "End follows again")

print(f"stack_test: {count} checks passed")
