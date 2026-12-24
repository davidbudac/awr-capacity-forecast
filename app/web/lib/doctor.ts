/** What doctor.sql prints, as data. */
export type CheckStatus = "PASS" | "WARN" | "FAIL" | "INFO";
export interface CheckItem {
  status: CheckStatus;
  label: string;
  detail: string;
  /** Lines the script prints under the item. */
  notes: string[];
}
export interface CheckSection {
  no: number | null;
  title: string;
  items: CheckItem[];
  /** Tables and advice that belong to no single line. */
  text: string[];
}

const ITEM = /^ {2}\[(PASS|WARN|FAIL|INFO)\s*\] (.{1,30})(?: (.*))?$/;
const NEED = /^ {2}(\S.*?) {2,}(\d+) +(\d+) +(PASS|WARN|FAIL)\s*$/;
const RULE = /^-{20,}\s*$/;

/** The LINESIZE of doctor.sql: a longer line goes on in the next one, mid-word. A blank at the break is trimmed. */
const WIDTH = 200;
function unwrap(printed: string[]): string[] {
  const lines: string[] = [];
  let open = false;
  for (const line of printed) {
    const text = line.length === WIDTH - 1 ? `${line} ` : line;
    lines.push(open && line.trim() !== "" && !line.startsWith("  ") ? lines.pop()! + text : text);
    open = text.length >= WIDTH;
  }
  return lines;
}

export function parseDoctor(output: string): CheckSection[] {
  const lines = unwrap(output.split(/\r?\n/));
  const sections: CheckSection[] = [];
  let at: CheckSection | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (lines[i + 1] !== undefined && RULE.test(lines[i + 1]!) && line.trim() !== "") {
      const m = /^\s*(?:(\d+)\. )?(.*)$/.exec(line)!;
      at = { no: m[1] ? Number(m[1]) : null, title: m[2]!.replace(/ \(.*\)$/, "").trim(), items: [], text: [] };
      if (at.title !== "Summary") sections.push(at);
      i++;
      continue;
    }
    if (!at) continue;
    const item = ITEM.exec(line);
    const need = item ? null : NEED.exec(line);
    if (item) at.items.push({ status: item[1] as CheckStatus, label: item[2]!.trim(), detail: (item[3] ?? "").trim(), notes: [] });
    else if (need) at.items.push({ status: need[4] as CheckStatus, label: need[1]!.replace(/ \(.*\)$/, ""), detail: `${need[3]} of ${need[2]} days`, notes: [] });
    else if (line.startsWith("         ") && at.items.length > 0 && at.text.length === 0) at.items.at(-1)!.notes.push(line.trim());
    else if (line.trim() !== "" && !/^ {2}feature +need/.test(line)) at.text.push(line.replace(/^ {2}/, ""));
  }
  return sections;
}
