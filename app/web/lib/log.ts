import { useEffect, useState } from "react";
import { isDone, type TaskInfo, type TaskLogLine } from "../../shared/domain.ts";
import { api, onServerEvent } from "./api.ts";

/** The log as it is written: what is stored first, then what the event stream adds. */
export function useLog(task: TaskInfo): TaskLogLine[] {
  const [lines, setLines] = useState<TaskLogLine[]>([]);
  const done = isDone(task.state);
  useEffect(() => {
    let live = true;
    const add = (more: TaskLogLine[]) => setLines((have) => { const last = have.at(-1)?.seq ?? -1; const fresh = more.filter((l) => l.seq > last); return fresh.length ? [...have, ...fresh] : have; });
    const off = onServerEvent((e) => { if (e.type === "task-log" && e.taskId === task.id) add(e.lines); });
    void api<TaskLogLine[]>("GET", `/tasks/${task.id}/log`).then((all) => { if (live) setLines((have) => [...all, ...have.filter((l) => l.seq > (all.at(-1)?.seq ?? -1))]); }).catch(() => undefined);
    return () => {
      live = false;
      off();
    };
    // Asked again when the task ends, for lines that came while the stream was away.
  }, [task.id, done]);
  return lines;
}
