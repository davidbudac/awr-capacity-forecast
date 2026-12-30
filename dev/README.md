# dev/: the development record

Nothing here is needed to install, run or test the suite. It is kept for
contributors who want to know why the code is the way it is.

- `PLAN.md`: the milestone log, M1 onward, each milestone with what it
  changed and how it was verified. Release 27.0 is the first public
  release; the number continues this internal count.
- `plans/`: work orders written by a code audit in 2026-11, with their
  status (`plans/README.md`).
- `stack.py`: a terminal screen that shows, starts and stops what a
  development machine runs for this project (database VMs, Oracle, ELK,
  Filebeat, ORDS, Grafana, the control center). The parts of one machine are
  named in `dev/stack.toml`, which is not tracked; the head of `stack.py`
  shows its format. Without it the screen lists the three containers of this
  repository.

Design rationale for readers of the code is in `docs/design.md`, the agent
working notes in `CLAUDE.md`, the user-visible changes per release in
`CHANGELOG.md`.
