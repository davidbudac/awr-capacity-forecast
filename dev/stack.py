#!/usr/bin/env python3
"""dev/stack.py: a terminal screen for the parts this project runs on.

    dev/stack.py                         the screen (keys: ? shows them)
    dev/stack.py status                  one line per part, exit 1 on a fault
    dev/stack.py start|stop|restart NAME start also starts what NAME needs
    dev/stack.py start|stop all          stop all leaves the shared parts running
    dev/stack.py run NAME KEY            an extra action, e.g. run filebeat e
    dev/stack.py logs NAME               follow the log
      -y  do not ask before a stop

Parts of this repository (control center, ORDS, Grafana) are always listed.
Those of one machine come from dev/stack.toml, which is not tracked; a
section left out leaves its part out:

    address = "127.0.0.1"          # where the ELK ports answer
                                   # (default: the tailnet address, else 127.0.0.1)
    [vm]
    domains = ["db1", "db2"]       # libvirt, started together; the first
                                   # one is the database host
    [database]
    ssh   = "ssh oracle@dbhost"    # as the Oracle software owner
    sid   = "cdb1"
    pdb   = "PDB1"
    start = "~/bin/db.sh start"    # run on the host, safe to repeat
    stop  = "~/bin/db.sh stop"
    [elk]
    project = "docker-elk"         # the compose project
    [filebeat]                     # on the database host
    dir = "/path/to/filebeat"
    [export]                       # elk/export.sh on the database host
    dir     = "~/awr-capacity-forecast"
    schemas = ["AWRCAP"]
    [ords]
    alias = "awrcap"               # default: ORDS_ALIAS in grafana/.env

Needs Python 3.11 and the clients of what is listed (docker, virsh, ssh).
"""
import collections
import concurrent.futures
import curses
import enum
import json
import locale
import os
import re
import shlex
import signal
import subprocess
import sys
import textwrap
import threading
import time
import tomllib
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "dev" / "stack.toml"
SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
               "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3"]
CONTROL = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|[\x00-\x08\x0b-\x1f\x7f]")


class State(enum.Enum):
    UP = ("●", "up")
    PARTIAL = ("◐", "partly up")
    STARTING = ("◌", "starting")
    DOWN = ("○", "stopped")
    FAULT = ("✕", "fault")
    UNKNOWN = ("·", "checking")

    @property
    def usable(self):
        return self in (State.UP, State.PARTIAL)


@dataclass(frozen=True)
class Reading:
    state: State
    detail: str = ""


@dataclass
class Facts:
    """What one round of polling saw. An error is kept as text beside the data."""
    containers: dict = field(default_factory=dict)
    docker_error: str = ""
    domains: dict = field(default_factory=dict)
    virsh_error: str = ""
    host: dict | None = None
    host_error: str = ""
    http: dict = field(default_factory=dict)


@dataclass(frozen=True)
class Command:
    argv: tuple
    stdin: str = ""


def sh(*argv, stdin=""):
    return Command(tuple(argv), stdin)


@dataclass(frozen=True)
class Action:
    label: str
    commands: tuple


# --------------------------------------------------------------------- parts

@dataclass(frozen=True, kw_only=True)
class Part:
    id: str
    name: str
    what: str
    needs: tuple = ()
    shared: bool = False
    url: str = ""
    grace: int = 180
    timeout: int = 180
    extras: dict = field(default_factory=dict)

    def log(self, facts):
        return None


@dataclass(frozen=True, kw_only=True)
class Container(Part):
    project: str
    service: str
    compose: str = ""
    probe: str = ""
    healthy: tuple = (200,)
    partial: dict = field(default_factory=dict)

    def _row(self, facts):
        return facts.containers.get((self.project, self.service))

    def read(self, facts):
        if facts.docker_error:
            return Reading(State.UNKNOWN, facts.docker_error)
        row = self._row(facts)
        if row is None:
            return Reading(State.DOWN, "no container yet")
        status = row["Status"]
        if row["State"] == "restarting" or "(unhealthy)" in status:
            return Reading(State.FAULT, status)
        if row["State"] != "running":
            return Reading(State.DOWN, status)
        code = facts.http.get(self.probe)
        if not self.probe or code in self.healthy:
            return Reading(State.UP, status)
        if code in self.partial:
            return Reading(State.PARTIAL, self.partial[code])
        return Reading(State.STARTING, "running, " + (f"HTTP {code}" if code else "no answer"))

    def start(self, facts):
        row = self._row(facts)
        if row:
            return [sh("docker", "start", row["Names"])]
        if self.compose:
            return [sh("docker", "compose", "-f", str(ROOT / self.compose), "up", "-d", self.service)]
        raise RuntimeError(f"no container for {self.name}: create it in the compose project {self.project}")

    def stop(self, facts):
        row = self._row(facts)
        return [sh("docker", "stop", row["Names"])] if row else []

    def log(self, facts):
        row = self._row(facts)
        return sh("docker", "logs", "-f", "--tail", "300", row["Names"]) if row else None


@dataclass(frozen=True, kw_only=True)
class Machines(Part):
    domains: tuple

    def read(self, facts):
        if facts.virsh_error:
            return Reading(State.UNKNOWN, facts.virsh_error)
        states = {d: facts.domains.get(d, "not defined") for d in self.domains}
        off = [f"{d} {s}" for d, s in states.items() if s != "running"]
        if all(s in ("shut off", "not defined") for s in states.values()):
            return Reading(State.DOWN, ", ".join(off))
        if states[self.domains[0]] != "running":
            return Reading(State.FAULT, ", ".join(off))
        if facts.host is None:
            return Reading(State.STARTING, facts.host_error or "running, no ssh yet")
        if off:
            return Reading(State.PARTIAL, ", ".join(off))
        return Reading(State.UP, f"{len(states)} running")

    def start(self, facts):
        verbs = {"shut off": "start", "crashed": "start", "paused": "resume", "pmsuspended": "dompmwakeup"}
        return [virsh(verbs[facts.domains[d]], d) for d in self.domains if facts.domains.get(d) in verbs]

    def stop(self, facts):
        return [virsh("shutdown", d) for d in reversed(self.domains) if facts.domains.get(d) == "running"]


@dataclass(frozen=True, kw_only=True)
class HostPart(Part):
    ssh: str

    def remote(self, script):
        head, *rest = shlex.split(self.ssh)
        return sh(head, *SSH_OPTIONS, *rest, "bash -s", stdin=script + "\n")

    def read(self, facts):
        if facts.host is None:
            return Reading(State.DOWN, facts.host_error or "its host is off")
        return self.read_host(facts.host)


@dataclass(frozen=True, kw_only=True)
class Database(HostPart):
    sid: str
    pdb: str
    start_script: str
    stop_script: str

    def read_host(self, host):
        if host.get("pmon") != "1":
            booting = host.get("boot") == "starting"
            return Reading(State.STARTING if booting else State.DOWN,
                           "the host is still booting" if booting else "no instance")
        role, mode, pdb = host.get("role", ""), host.get("mode", ""), host.get("pdb", "")
        if not mode:
            return Reading(State.STARTING, host.get("dberror") or "instance up, database not mounted")
        text = f"{role.lower()}, {mode.lower()}, {self.pdb} {pdb.lower() or 'unknown'}"
        if role != "PRIMARY":
            return Reading(State.FAULT, text + ": the primary is on another host")
        if mode != "READ WRITE":
            return Reading(State.STARTING, text)
        return Reading(State.UP if pdb == "READ WRITE" else State.PARTIAL, text)

    def start(self, facts):
        # A booting host starts its database itself: two startups at once collide.
        return [self.remote(
            "timeout 900 systemctl is-system-running --wait >/dev/null\n"
            f"{self.start_script} || exit 1\n"
            + oracle_env(self.sid) +
            "sqlplus -s -L / as sysdba <<'SQL'\n"
            "whenever sqlerror exit failure\nset feedback off serveroutput on\n"
            "declare m varchar2(20); begin\n"
            f"  select open_mode into m from v$pdbs where name = '{self.pdb}';\n"
            f"  if m = 'MOUNTED' then execute immediate 'alter pluggable database {self.pdb} open'; end if;\n"
            "end;\n/\nexit\nSQL")]

    def stop(self, facts):
        return [self.remote(self.stop_script)]

    def log(self, facts):
        return self.remote(oracle_env(self.sid) +
                           f'exec tail -n 300 -F "$(ls -t $ORACLE_BASE/diag/rdbms/*/{self.sid}/trace/alert_{self.sid}.log | head -1)"')


@dataclass(frozen=True, kw_only=True)
class Filebeat(HostPart):
    dir: str

    def read_host(self, host):
        pid = host.get("filebeat")
        if not pid:
            return Reading(State.DOWN, "not running")
        if host.get("shipping") == "1":
            return Reading(State.UP, f"pid {pid}, connected to Logstash")
        return Reading(State.PARTIAL, f"pid {pid}, no connection to Logstash (it opens one when it has data)")

    def start(self, facts):
        return [self.remote(
            f"cd {self.dir} || exit 1\n"
            "pgrep -x filebeat >/dev/null && exit 0\n"
            f"setsid nohup ./filebeat -c {self.dir}/filebeat.yml >>logs/nohup.out 2>&1 </dev/null &\n"
            "echo $! >filebeat.pid\nsleep 2\npgrep -x filebeat >/dev/null || { tail -5 logs/nohup.out; exit 1; }")]

    def stop(self, facts):
        return [self.remote("pkill -x filebeat; for i in $(seq 30); do pgrep -x filebeat >/dev/null || exit 0; sleep 1; done; exit 1")]

    def log(self, facts):
        return self.remote(f'exec tail -n 300 -F "$(ls -t {self.dir}/logs/filebeat* | head -1)"')


def virsh(*args):
    return sh("virsh", "-c", "qemu:///system", *args)


def oracle_env(sid):
    return f"export ORACLE_SID={sid} ORAENV_ASK=NO; . oraenv >/dev/null 2>&1\n"


# ------------------------------------------------------------------- catalog

def env_file(path):
    values = {}
    if path.is_file():
        for line in path.read_text().splitlines():
            key, eq, value = line.partition("=")
            if eq and not key.lstrip().startswith("#"):
                values[key.strip()] = value.strip().strip("\"'")
    return values


def tailnet_address():
    try:
        out = subprocess.run(["tailscale", "ip", "-4"], capture_output=True, text=True, timeout=5).stdout.split()
    except (OSError, subprocess.TimeoutExpired):
        out = []
    return out[0] if out else "127.0.0.1"


def catalog(config, app_env, grafana_env, address):
    """The parts in start order. `needs` may name a part this machine does not list."""
    parts = []
    db = config.get("database")
    if "vm" in config:
        parts.append(Machines(
            id="vm", name="Database VMs", domains=tuple(config["vm"]["domains"]), shared=True, timeout=900,
            what="The libvirt machines under the database. They start and stop together."))
    if db:
        parts.append(Database(
            id="db", name=f"Oracle {db['sid']}", needs=("vm",), shared=True, timeout=900, grace=600,
            ssh=db["ssh"], sid=db["sid"], pdb=db["pdb"], start_script=db["start"], stop_script=db["stop"],
            what=f"The database the suite is installed in, and its listener. Schemas live in {db['pdb']}."))
    if "elk" in config:
        def elk(id, name, what, port, path, healthy, needs=(), link=False):
            url = f"http://{address}:{port}"
            return Container(id=id, name=name, what=what, project=config["elk"]["project"], service=id,
                             needs=needs, shared=True, url=url if link else "", probe=url + path, healthy=healthy)
        parts += [
            elk("elasticsearch", "Elasticsearch", "Holds the index awrcap-capacity.", 9200, "/", (200, 401), link=True),
            elk("logstash", "Logstash", "Takes the export from Filebeat and writes it to Elasticsearch.",
                9600, "/", (200,), ("elasticsearch",)),
            elk("kibana", "Kibana", "The four awrcap dashboards over the export.",
                5601, "/api/status", (200,), ("elasticsearch",), link=True)]
    if db and "filebeat" in config:
        extras = {}
        part = dict(id="filebeat", name="Filebeat", needs=("vm", "logstash"), shared=True, ssh=db["ssh"],
                    dir=config["filebeat"]["dir"],
                    what="Runs on the database host and ships elk/export.sh files to Logstash. Dies with the VM.")
        if "export" in config:
            ex = config["export"]
            extras["e"] = Action("export now", tuple(
                Filebeat(**part).remote(f"cd {ex['dir']} && elk/export.sh --sid {db['sid']} "
                                        f"--container {db['pdb']} --schema {s}") for s in ex["schemas"]))
        parts.append(Filebeat(**part, extras=extras))

    bind = grafana_env.get("BIND_ADDR", "127.0.0.1")
    alias = config.get("ords", {}).get("alias") or grafana_env.get("ORDS_ALIAS", "awrcap")
    ords = f"http://{bind}:{grafana_env.get('ORDS_HOST_PORT', '8181')}/ords/{alias}/awrcap/"
    parts += [
        Container(id="ords", name="ORDS", project="grafana", service="ords", compose="grafana/docker-compose.yml",
                  needs=("db",), url=ords, probe=ords + "containers", healthy=(200, 401),
                  partial={404: "answers, but this schema alias has no awrcap module"},
                  what="The REST module Grafana reads. It asks for a token, so 401 is a healthy answer."),
        Container(id="grafana", name="Grafana", project="grafana", service="grafana", compose="grafana/docker-compose.yml",
                  needs=("ords",), url=f"http://{bind}:3001", probe=f"http://{bind}:3001/api/health",
                  what="The four awrcap boards over ORDS."),
    ]
    app = f"http://{app_env.get('BIND_ADDR', '127.0.0.1')}:{app_env.get('PORT', '7820')}"
    parts.append(Container(
        id="control-center", name="Control center", project="awrcap-control-center", service="control-center",
        compose="app/compose.yml", needs=("db",), url=app_env.get("AWRCAP_PUBLIC_URL") or app, probe=app + "/healthz",
        what="The web app from app/: targets, reports, schedules, alerts.",
        extras={"b": Action("rebuild from this checkout", (
            sh("docker", "compose", "-f", str(ROOT / "app/compose.yml"), "up", "-d", "--build"),))}))
    return parts


def load_catalog():
    config = tomllib.loads(CONFIG.read_text()) if CONFIG.is_file() else {}
    return catalog(config, env_file(ROOT / "app/.env"), env_file(ROOT / "grafana/.env"),
                   config.get("address") or tailnet_address())


# --------------------------------------------------------------------- plans

def start_plan(parts, readings, targets):
    """Targets and what they need, in catalog order, less what already serves."""
    by_id = {p.id: p for p in parts}
    wanted, stack = set(), [t.id for t in targets]
    while stack:
        part = by_id.get(stack.pop())
        if part and part.id not in wanted:
            wanted.add(part.id)
            stack += part.needs
    chosen = {t.id for t in targets}
    return [p for p in parts if p.id in wanted
            and readings[p.id].state is not State.UP
            and (p.id in chosen or not readings[p.id].state.usable)]


def dependents(parts, readings, part):
    """Running parts that need this one, directly or through another."""
    hit = {part.id}
    for p in parts:
        if hit & set(p.needs):
            hit.add(p.id)
    return [p for p in parts if p.id in hit and p is not part
            and readings[p.id].state not in (State.DOWN, State.UNKNOWN)]


def own_running(parts, readings):
    return [p for p in reversed(parts) if not p.shared
            and readings[p.id].state not in (State.DOWN, State.UNKNOWN)]


# ------------------------------------------------------------------- polling

def capture(command, timeout=20):
    try:
        r = subprocess.run(command.argv, input=command.stdin, capture_output=True, text=True,
                           timeout=timeout, errors="replace")
    except FileNotFoundError:
        return "", f"{command.argv[0]} is not installed"
    except subprocess.TimeoutExpired:
        return "", f"{command.argv[0]} did not answer in {timeout} s"
    if r.returncode:
        lines = (r.stderr.strip() or f"{command.argv[0]} exit {r.returncode}").splitlines()
        return r.stdout, CONTROL.sub("", lines[-1])
    return r.stdout, ""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)


def http_code(url):
    try:
        with OPENER.open(url, timeout=6) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except (OSError, ValueError, urllib.error.URLError):
        return None


def host_script(sid, pdb):
    return (
        "echo boot=$(systemctl is-system-running)\n"
        "pid=$(pgrep -x filebeat | head -1); echo filebeat=$pid\n"
        "[ -n \"$pid\" ] && ss -Htn state established '( dport = :5044 )' | grep -q . && echo shipping=1\n"
        f"pgrep -x ora_pmon_{sid} >/dev/null || exit 0\n"
        "echo pmon=1\n" + oracle_env(sid) +
        "timeout 15 sqlplus -s -L / as sysdba <<'SQL'\n"
        "set pages 0 feedback off heading off\n"
        "select 'role='||database_role||chr(10)||'mode='||open_mode from v$database;\n"
        f"select 'pdb='||open_mode from v$pdbs where name = '{pdb}';\nexit\nSQL")


def parse_host(text):
    host = {}
    for line in text.splitlines():
        key, eq, value = line.strip().partition("=")
        if eq and key in ("boot", "filebeat", "shipping", "pmon", "role", "mode", "pdb"):
            host[key] = value.strip()
        elif re.match(r"(ORA|SP2)-\d+", line) and "dberror" not in host:
            host["dberror"] = line.strip()
    return host


class Monitor:
    """Polls in the background; `readings` is replaced whole, never edited."""
    HOST_EVERY = 15

    def __init__(self, parts):
        self.parts = parts
        self.readings = {p.id: Reading(State.UNKNOWN) for p in parts}
        self.facts = Facts()
        self.at = 0.0
        self.busy = False
        self.round = threading.Condition()
        self._asked = self._served = 0
        self._starting_since = {}
        self._host_at = 0.0
        self._kick = threading.Event()
        self._pool = concurrent.futures.ThreadPoolExecutor(12)

    def run_forever(self):
        while True:
            self._kick.clear()
            self.poll()
            self._kick.wait(2 if self.busy else 5)

    def start(self):
        threading.Thread(target=self.run_forever, daemon=True).start()

    def kick(self):
        """Ask for a round that reads everything; returns its number."""
        with self.round:
            self._asked += 1
            self._kick.set()
            return self._asked

    def fresh(self, timeout=60):
        """Wait for a round that began after this call."""
        ticket = self.kick()
        with self.round:
            self.round.wait_for(lambda: self._served >= ticket, timeout)

    def poll(self):
        with self.round:
            asked = self._asked
        if asked != self._served:
            self._host_at = 0.0
        facts = self.gather()
        readings = {p.id: self._judge(p, p.read(facts)) for p in self.parts}
        with self.round:
            self.facts, self.readings, self.at = facts, readings, time.time()
            self._served = asked
            self.round.notify_all()

    def _judge(self, part, reading):
        if reading.state is not State.STARTING:
            self._starting_since.pop(part.id, None)
            return reading
        since = self._starting_since.setdefault(part.id, time.monotonic())
        if time.monotonic() - since > part.grace:
            return Reading(State.FAULT, f"{reading.detail}, for {part.grace // 60} min")
        return reading

    def gather(self):
        machines = next((p for p in self.parts if isinstance(p, Machines)), None)
        database = next((p for p in self.parts if isinstance(p, Database)), None)
        probes = {p.probe for p in self.parts if isinstance(p, Container) and p.probe}
        docker = self._pool.submit(capture, sh("docker", "ps", "-a", "--no-trunc", "--format", "json"))
        domains = self._pool.submit(capture, virsh("list", "--all")) if machines else None
        codes = {url: self._pool.submit(http_code, url) for url in probes}

        facts = Facts()
        out, facts.docker_error = docker.result()
        for line in out.splitlines():
            row = json.loads(line)
            labels = dict(l.partition("=")[::2] for l in row["Labels"].split(","))
            key = (labels.get("com.docker.compose.project"), labels.get("com.docker.compose.service"))
            if all(key):
                facts.containers[key] = row
        if machines:
            out, facts.virsh_error = domains.result()
            for line in out.splitlines()[2:]:
                fields = line.split(None, 2)
                if len(fields) == 3:
                    facts.domains[fields[1]] = fields[2].strip()
        if database:
            self._gather_host(facts, machines, database)
        facts.http = {url: code.result() for url, code in codes.items()}
        return facts

    def _gather_host(self, facts, machines, database):
        if machines and not facts.virsh_error and facts.domains.get(machines.domains[0]) != "running":
            facts.host_error = "its host is off"
            self._host_at = 0.0
            return
        if self.facts.host is not None and time.monotonic() - self._host_at < self.HOST_EVERY:
            facts.host = self.facts.host
            return
        out, error = capture(database.remote(host_script(database.sid, database.pdb)), 30)
        self._host_at = time.monotonic()
        parsed = parse_host(out)
        if "boot" in parsed:
            facts.host = parsed
        else:
            facts.host_error = error or "no answer over ssh"


# ---------------------------------------------------------------- operations

class Cancelled(Exception):
    pass


class Stream:
    """A command whose output lands line by line in `sink`."""

    def __init__(self, command, sink):
        self.process = subprocess.Popen(
            command.argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, errors="replace", start_new_session=True)
        self.thread = threading.Thread(target=self._pump, args=(command.stdin, sink), daemon=True)
        self.thread.start()

    def _pump(self, stdin, sink):
        try:
            self.process.stdin.write(stdin)
            self.process.stdin.close()
        except BrokenPipeError:
            pass
        for line in self.process.stdout:
            text = CONTROL.sub("", line.expandtabs(4).rstrip("\r\n").split("\r")[-1])
            if text.strip():
                sink(text)

    def stop(self):
        try:
            os.killpg(self.process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass


class Operator:
    """Runs one operation at a time: a list of (verb, part) steps."""

    def __init__(self, monitor, sink):
        self.monitor, self.sink = monitor, sink
        self.title = ""
        self.ok = None
        self._cancel = threading.Event()
        self._thread = None

    @property
    def running(self):
        return self._thread is not None and self._thread.is_alive()

    def submit(self, title, steps):
        if self.running:
            return False
        self.title, self.ok = title, None
        self._cancel.clear()
        self._thread = threading.Thread(target=self._run, args=(steps,), daemon=True)
        self._thread.start()
        return True

    def cancel(self):
        self._cancel.set()

    def wait(self):
        while self.running:
            self._thread.join(0.5)
        return self.ok

    def _run(self, steps):
        self.monitor.busy = True
        self.sink(f"== {self.title}")
        try:
            for verb, part in steps:
                self._step(verb, part)
            self.ok = True
            self.sink(f"== {self.title}: done")
        except Cancelled:
            self.ok = False
            self.sink(f"== {self.title}: cancelled; docker, libvirt or the host may still finish the last command")
        except Exception as e:
            self.ok = False
            self.sink(f"== {self.title}: FAILED: {e}")
        finally:
            self.monitor.busy = False
            self.monitor.kick()

    def _step(self, verb, part):
        self.monitor.fresh()
        facts = self.monitor.facts
        if verb == "start":
            self._commands(part.start(facts))
            self._await(part, lambda s: s.usable, "ready")
        elif verb == "stop":
            self._commands(part.stop(facts))
            self._await(part, lambda s: s is State.DOWN, "stopped")
        else:
            self._commands(part.extras[verb].commands)

    def _commands(self, commands):
        for command in commands:
            shown = " ".join(command.argv)
            self.sink("$ " + shown + (f"  ({command.stdin.strip().splitlines()[-1][:80]})"
                                      if command.stdin and "SQL" not in command.stdin else ""))
            stream = Stream(command, self.sink)
            while stream.process.poll() is None:
                if self._cancel.wait(0.2):
                    stream.stop()
                    raise Cancelled
            stream.thread.join(2)
            if stream.process.returncode:
                raise RuntimeError(f"{command.argv[0]} ended with exit {stream.process.returncode}")

    def _await(self, part, reached, word):
        deadline, said = time.monotonic() + part.timeout, None
        while True:
            self.monitor.fresh()
            reading = self.monitor.readings[part.id]
            if reached(reading.state):
                self.sink(f"{part.name}: {word} ({reading.detail})" if reading.detail else f"{part.name}: {word}")
                return
            if reading.detail != said:
                said = reading.detail
                self.sink(f"{part.name}: waiting, {said or reading.state.value[1]}")
            if time.monotonic() > deadline:
                raise RuntimeError(f"{part.name} is not {word} after {part.timeout} s: {reading.detail}")
            if self._cancel.wait(1):
                raise Cancelled


@dataclass(frozen=True)
class Proposal:
    """An operation with what a person should know before it runs."""
    title: str
    steps: tuple
    warnings: tuple = ()

    @property
    def warning(self):
        return " ".join(sentence(w) + "." for w in self.warnings)


def sentence(text):
    return text[:1].upper() + text[1:]


def names(parts):
    return ", ".join(p.name for p in parts)


def propose(verb, parts, readings, part=None):
    """The operation behind a key or an argument; a string says why there is none."""
    if verb == "start":
        plan = start_plan(parts, readings, [part] if part else parts)
        if not plan:
            return f"{part.name if part else 'Everything'} is up"
        others = [p for p in plan if p is not part]
        warn = (f"starts {names(others)}{' first' if part else ''}",) if others else ()
        return Proposal(f"start {part.name if part else 'everything'}", tuple(("start", p) for p in plan), warn)
    if verb == "stop" and part is None:
        plan = own_running(parts, readings)
        if not plan:
            return "None of this project's own parts is running"
        return Proposal("stop this project's parts", tuple(("stop", p) for p in plan),
                        (f"stops {names(plan)}", "the shared parts keep running"))
    if verb in ("stop", "restart"):
        if verb == "stop" and readings[part.id].state is State.DOWN:
            return f"{part.name} is stopped"
        warn = [f"{part.name} is shared: other projects on this machine use it"] if part.shared else []
        hit = dependents(parts, readings, part)
        if hit:
            warn.append(f"{names(hit)} need{'s' if len(hit) == 1 else ''} it and will fail meanwhile")
        steps = [("stop", part)] if verb == "stop" else \
                ([] if readings[part.id].state is State.DOWN else [("stop", part)]) + [("start", part)]
        return Proposal(f"{verb} {part.name}", tuple(steps), tuple(warn) or (f"{verb}s it now",))
    action = part.extras[verb]
    return Proposal(f"{part.name}: {action.label}", ((verb, part),))


# -------------------------------------------------------------------- screen

HELP = """\
Up, Down        choose a part
s               start it, and first what it needs
x               stop it (asks)
r               restart it (asks)
l               follow its log
e, b            its own action, when the bottom line shows one
a               start everything
z               stop this project's own parts (asks), shared parts stay
o               the whole activity log
c               cancel the running operation
g               check again now
q               leave; parts keep running

●  up           ◐  up, but something is missing
◌  starting     ○  stopped          ✕  fault

A part marked "shared" serves other projects on this machine too.
In a log: Up, Down, PgUp, PgDn scroll, End follows, q goes back."""


class Pager:
    """A scrolling view over a growing list of lines."""

    def __init__(self, title, lines, stream=None, follow=True):
        self.title, self.lines, self.stream = title, lines, stream
        self.top = None if follow else 0

    def key(self, key, height):
        last = max(0, len(self.lines) - height)
        top = last if self.top is None else min(self.top, last)
        moves = {curses.KEY_UP: -1, ord("k"): -1, curses.KEY_DOWN: 1, ord("j"): 1,
                 curses.KEY_PPAGE: -height, curses.KEY_NPAGE: height, ord(" "): height,
                 curses.KEY_HOME: -last, curses.KEY_END: last + 1}
        if key in moves:
            top = max(0, top + moves[key])
            self.top = None if top >= last else top


class Screen:
    def __init__(self, parts):
        self.parts = parts
        self.activity = collections.deque(maxlen=5000)
        self.monitor = Monitor(parts)
        self.operator = Operator(self.monitor, self.say)
        self.selected = 0
        self.pager = None
        self.asking = None
        self.note = ""

    def say(self, text):
        self.activity.append(f"{time.strftime('%H:%M:%S')}  {text}")

    def run(self, window):
        self.window = window
        curses.curs_set(0)
        curses.use_default_colors()
        for i, colour in enumerate((curses.COLOR_GREEN, curses.COLOR_YELLOW, curses.COLOR_RED), 1):
            curses.init_pair(i, colour, -1)
        green, yellow, red = (curses.color_pair(i) for i in (1, 2, 3))
        self.colour = {State.UP: green, State.PARTIAL: yellow, State.STARTING: yellow,
                       State.FAULT: red | curses.A_BOLD, State.DOWN: curses.A_DIM, State.UNKNOWN: curses.A_DIM}
        window.timeout(250)
        self.monitor.start()
        while True:
            self.draw()
            key = window.getch()
            if key not in (-1, curses.KEY_RESIZE) and self.key(key):
                return

    # -- keys

    def key(self, key):
        if self.pager:
            if key in (ord("q"), 27, curses.KEY_LEFT):
                if self.pager.stream:
                    self.pager.stream.stop()
                self.pager = None
            else:
                self.pager.key(key, self.window.getmaxyx()[0] - 2)
            return False
        if self.asking:
            proposal, self.asking = self.asking, None
            if key in (ord("y"), ord("Y")):
                if proposal == "quit":
                    self.operator.cancel()
                    self.operator.wait()
                    return True
                self.submit(proposal)
            else:
                self.note = "Nothing done"
            return False
        self.note = ""
        part = self.parts[self.selected]
        char = chr(key) if 0 < key < 128 else ""
        if key == curses.KEY_UP or char == "k":
            self.selected = max(0, self.selected - 1)
        elif key == curses.KEY_DOWN or char == "j":
            self.selected = min(len(self.parts) - 1, self.selected + 1)
        elif char == "q":
            if not self.operator.running:
                return True
            self.asking = "quit"
        elif char in ("s", "x", "r"):
            self.offer({"s": "start", "x": "stop", "r": "restart"}[char], part)
        elif char in ("a", "z"):
            self.offer({"a": "start", "z": "stop"}[char], None)
        elif char and char in part.extras:
            self.offer(char, part)
        elif char == "l":
            command = part.log(self.monitor.facts)
            if command:
                lines = collections.deque(maxlen=5000)
                self.pager = Pager(f"{part.name} log", lines, Stream(command, lines.append))
            else:
                self.note = f"{part.name} has no log here"
        elif char == "o":
            self.pager = Pager("Activity", self.activity)
        elif char == "?":
            self.pager = Pager("Keys", HELP.splitlines(), follow=False)
        elif char == "c":
            self.operator.cancel()
        elif char == "g":
            self.monitor.kick()
        return False

    def offer(self, verb, part):
        if self.operator.running:
            self.note = f"Busy: {self.operator.title}. c cancels it"
            return
        if not self.monitor.at:
            self.note = "Still checking what runs"
            return
        proposal = propose(verb, self.parts, self.monitor.readings, part)
        if isinstance(proposal, str):
            self.note = proposal
        elif proposal.warnings:
            self.asking = proposal
        else:
            self.submit(proposal)

    def submit(self, proposal):
        self.operator.submit(proposal.title, proposal.steps)

    # -- drawing

    def put(self, y, x, text, attr=0):
        height, width = self.window.getmaxyx()
        if 0 <= y < height and 0 <= x < width - 1:
            self.window.addnstr(y, x, text, width - 1 - x, attr)

    def bar(self, y, text, attr=curses.A_REVERSE):
        self.put(y, 0, text.ljust(self.window.getmaxyx()[1]), attr)

    def draw(self):
        self.window.erase()
        height, width = self.window.getmaxyx()
        if height < 8 or width < 40:
            self.put(0, 0, "Window too small")
        elif self.pager:
            self.draw_pager(height)
        else:
            self.draw_main(height, width)
        self.window.refresh()

    def draw_pager(self, height):
        lines, body = list(self.pager.lines), height - 2
        last = max(0, len(lines) - body)
        top = last if self.pager.top is None else min(self.pager.top, last)
        self.bar(0, f" {self.pager.title}")
        for i, line in enumerate(lines[top:top + body]):
            self.put(1 + i, 1, line)
        if not lines:
            self.put(1, 1, "Nothing yet", curses.A_DIM)
        where = "following" if self.pager.top is None and self.pager.stream else f"{min(top + body, len(lines))}/{len(lines)}"
        self.bar(height - 1, f" {where}   Up Down PgUp PgDn scroll   End last line   q back")

    def draw_main(self, height, width):
        readings = self.monitor.readings
        counts = collections.Counter(r.state for r in readings.values())
        summary = "   ".join(f"{n} {s.value[1]}" for s in State if (n := counts[s]))
        age = f"checked {int(time.time() - self.monitor.at)} s ago" if self.monitor.at else "checking"
        head = f" AWRCAP stack   {summary}"
        self.bar(0, head)
        if len(head) + len(age) + 4 < width:
            self.put(0, width - len(age) - 2, age, curses.A_REVERSE)

        shown = max(1, min(len(self.parts), height - 5))
        first = min(max(0, self.selected - shown + 1), len(self.parts) - shown)
        for row, part in enumerate(self.parts[first:first + shown]):
            chosen = first + row == self.selected
            reading, y = readings[part.id], 2 + row
            mark = curses.A_BOLD if chosen else 0
            self.put(y, 0, "›" if chosen else " ", curses.A_BOLD)
            self.put(y, 2, reading.state.value[0], self.colour[reading.state])
            self.put(y, 4, part.name, mark)
            self.put(y, 20, reading.state.value[1], self.colour[reading.state])
            self.put(y, 31, reading.detail, mark or curses.A_DIM)

        y = 2 + shown + 1
        bottom = height - 2
        part, reading = self.parts[self.selected], readings[self.parts[self.selected].id]
        for text, attr in self.describe(part, reading, width - 4):
            if y < bottom - 3:
                self.put(y, 2, text, attr)
                y += 1
        y += 1
        if y < bottom:
            running = self.operator.running
            head = f"Activity: {self.operator.title}, running" if running else "Activity"
            self.put(y, 2, head, curses.A_BOLD | (self.colour[State.STARTING] if running else 0))
            for i, line in enumerate(list(self.activity)[-(bottom - y - 1):] if bottom - y > 1 else []):
                failed = "FAILED" in line
                self.put(y + 1 + i, 2, line, self.colour[State.FAULT] if failed else curses.A_DIM)
        self.draw_foot(height, width, part)

    def describe(self, part, reading, width):
        by_id = {p.id: p for p in self.parts}
        yield part.name + ("   shared" if part.shared else ""), curses.A_BOLD
        for line in textwrap.wrap(part.what, width):
            yield line, 0
        if part.url:
            yield part.url, curses.A_UNDERLINE
        needs = [by_id[n] for n in part.needs if n in by_id]
        if needs:
            missing = [p for p in needs if not self.monitor.readings[p.id].state.usable]
            yield (f"Needs {names(needs)}" + (f"   not up: {names(missing)}" if missing else ""),
                   self.colour[State.PARTIAL] if missing else curses.A_DIM)
        if len(reading.detail) > width - 29:
            for line in textwrap.wrap(reading.detail, width):
                yield line, curses.A_DIM

    def draw_foot(self, height, width, part):
        if self.asking == "quit":
            text = f"{self.operator.title} is running. Cancel it and leave?  y / n"
        elif self.asking:
            text = f"{sentence(self.asking.title)}?  {self.asking.warning}  y / n"
        elif self.note:
            text = self.note
        else:
            extras = "".join(f"  {k} {a.label}" for k, a in part.extras.items())
            self.bar(height - 1, f" ? keys  q leave  s start  x stop  r restart  l log{extras}  a start all  z stop ours")
            return
        lines = textwrap.wrap(text, width - 3)[:height - 2]
        for i, line in enumerate(lines):
            self.bar(height - len(lines) + i, " " + line,
                     curses.A_REVERSE | (self.colour[State.STARTING] if self.asking else 0))


# -------------------------------------------------------------- command line

def fail(text):
    print(f"stack.py: {text}", file=sys.stderr)
    return 2


def main(argv):
    if "-h" in argv or "--help" in argv:
        print(__doc__)
        return 0
    yes = "-y" in argv
    args = [a for a in argv if a != "-y"]
    parts = load_catalog()
    if not args:
        if not sys.stdin.isatty() or not sys.stdout.isatty():
            return fail("the screen needs a terminal; try: dev/stack.py status")
        locale.setlocale(locale.LC_ALL, "")
        os.environ.setdefault("ESCDELAY", "25")
        curses.wrapper(Screen(parts).run)
        return 0

    verb, rest = args[0], args[1:]
    by_id = {p.id: p for p in parts}
    monitor = Monitor(parts)
    if verb == "status" and not rest:
        monitor.poll()
        for p in parts:
            r = monitor.readings[p.id]
            print(f"{r.state.value[0]} {p.id:<15} {r.state.value[1]:<10} {r.detail}" + (f"  {p.url}" if p.url else ""))
        return 1 if any(r.state is State.FAULT for r in monitor.readings.values()) else 0

    if verb not in ("start", "stop", "restart", "logs", "run") or len(rest) != (2 if verb == "run" else 1):
        return fail("usage: dev/stack.py [status | start|stop|restart|logs NAME | run NAME KEY] [-y]")
    if rest[0] == "all" and verb in ("start", "stop"):
        part = None
    elif rest[0] in by_id:
        part = by_id[rest[0]]
    else:
        return fail(f"no part {rest[0]}; there are: {', '.join(by_id)}")
    if verb == "run":
        verb = rest[1]
        if verb not in part.extras:
            return fail(f"{part.id} has no action {verb}")

    monitor.poll()
    if verb == "logs":
        command = part.log(monitor.facts)
        if not command:
            return fail(f"{part.name} has no log here")
        stream = Stream(command, print)
        try:
            return stream.process.wait()
        except KeyboardInterrupt:
            stream.stop()
            return 0

    proposal = propose(verb, parts, monitor.readings, part)
    if isinstance(proposal, str):
        print(proposal)
        return 0
    if proposal.warnings:
        print(f"{sentence(proposal.title)}? {proposal.warning}")
        if verb != "start" and not yes:
            if not sys.stdin.isatty():
                return fail("add -y to do it without a question")
            if input("Go on? [y/N] ").strip().lower() != "y":
                return 1
    monitor.start()
    operator = Operator(monitor, lambda text: print(text, flush=True))
    operator.submit(proposal.title, proposal.steps)
    try:
        return 0 if operator.wait() else 1
    except KeyboardInterrupt:
        operator.cancel()
        operator.wait()
        return 130


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
