/** A repeating time, as people pick it. It reads and writes cron (the app's schedules) and Oracle calendar syntax (scheduler jobs). */
export type When =
  | { every: "hour"; minute: number }
  | { every: "day"; hour: number; minute: number }
  | { every: "week"; days: readonly number[]; hour: number; minute: number }
  | { every: "month"; date: number; hour: number; minute: number }
  | { every: "custom"; text: string };

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const ORACLE_DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const WORKDAYS = "1,2,3,4,5";

const int = (s: string | undefined, max: number): number | null => (s !== undefined && /^\d{1,2}$/.test(s) && Number(s) <= max ? Number(s) : null);

function dayList(s: string): number[] | null {
  const days = new Set<number>();
  for (const part of s.split(",")) {
    const m = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    for (let d = from; d <= Number(m[2] ?? from); d++) days.add(d % 7);
  }
  return days.size ? [...days].sort() : null;
}

export function fromCron(cron: string): When {
  const custom: When = { every: "custom", text: cron.trim() };
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return custom;
  const [mi, h, dom, mon, dow] = f as [string, string, string, string, string];
  const minute = int(mi, 59);
  if (minute === null || mon !== "*") return custom;
  if (h === "*") return dom === "*" && dow === "*" ? { every: "hour", minute } : custom;
  const hour = int(h, 23);
  if (hour === null) return custom;
  if (dom === "*" && dow === "*") return { every: "day", hour, minute };
  if (dom === "*") {
    const days = dayList(dow);
    return days ? { every: "week", days, hour, minute } : custom;
  }
  const date = int(dom, 31);
  return date && dow === "*" ? { every: "month", date, hour, minute } : custom;
}

export function toCron(w: When): string {
  switch (w.every) {
    case "hour": return `${w.minute} * * * *`;
    case "day": return `${w.minute} ${w.hour} * * *`;
    case "week": return `${w.minute} ${w.hour} * * ${[...w.days].sort().join(",")}`;
    case "month": return `${w.minute} ${w.hour} ${w.date} * *`;
    case "custom": return w.text;
  }
}

export function fromCalendar(text: string): When {
  const custom: When = { every: "custom", text: text.trim() };
  const parts = new Map<string, string>();
  for (const p of text.toUpperCase().replace(/\s+/g, "").split(";").filter(Boolean)) {
    const [k, v] = p.split("=");
    if (!k || v === undefined || parts.has(k)) return custom;
    parts.set(k, v);
  }
  const freq = parts.get("FREQ");
  const known = { HOURLY: ["BYMINUTE"], DAILY: ["BYHOUR", "BYMINUTE"], WEEKLY: ["BYDAY", "BYHOUR", "BYMINUTE"], MONTHLY: ["BYMONTHDAY", "BYHOUR", "BYMINUTE"] }[freq ?? ""];
  if (!known || [...parts.keys()].some((k) => k !== "FREQ" && k !== "BYSECOND" && !known.includes(k)) || Number(parts.get("BYSECOND") ?? 0) !== 0) return custom;
  const minute = int(parts.get("BYMINUTE"), 59);
  const hour = int(parts.get("BYHOUR"), 23);
  if (minute === null) return custom;
  if (freq === "HOURLY") return { every: "hour", minute };
  if (hour === null) return custom;
  if (freq === "DAILY") return { every: "day", hour, minute };
  if (freq === "WEEKLY") {
    const days = (parts.get("BYDAY") ?? "").split(",").map((d) => ORACLE_DAYS.indexOf(d));
    return days.includes(-1) ? custom : { every: "week", days: days.sort(), hour, minute };
  }
  const date = int(parts.get("BYMONTHDAY"), 31);
  return date ? { every: "month", date, hour, minute } : custom;
}

export function toCalendar(w: When): string {
  const at = (hour: number, minute: number) => `BYHOUR=${hour};BYMINUTE=${minute};BYSECOND=0`;
  switch (w.every) {
    case "hour": return `FREQ=HOURLY;BYMINUTE=${w.minute};BYSECOND=0`;
    case "day": return `FREQ=DAILY;${at(w.hour, w.minute)}`;
    case "week": return `FREQ=WEEKLY;BYDAY=${[...w.days].sort().map((d) => ORACLE_DAYS[d]).join(",")};${at(w.hour, w.minute)}`;
    case "month": return `FREQ=MONTHLY;BYMONTHDAY=${w.date};${at(w.hour, w.minute)}`;
    case "custom": return w.text;
  }
}

const two = (n: number) => String(n).padStart(2, "0");
const nth = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

/** "Every day at 01:00", "Monday to Friday at 07:00" */
export function describe(w: When): string {
  switch (w.every) {
    case "hour": return `Every hour at :${two(w.minute)}`;
    case "day": return `Every day at ${two(w.hour)}:${two(w.minute)}`;
    case "week": {
      const days = [...w.days].sort();
      const names = days.length === 7 ? "Every day" : days.join() === WORKDAYS ? "Monday to Friday" : days.length === 1 ? `Every ${DAY_NAMES[days[0]!]}` : days.map((d) => DAY_NAMES[d]!.slice(0, 3)).join(", ");
      return `${names} at ${two(w.hour)}:${two(w.minute)}`;
    }
    case "month": return `The ${nth(w.date)} of each month at ${two(w.hour)}:${two(w.minute)}`;
    case "custom": return w.text;
  }
}
