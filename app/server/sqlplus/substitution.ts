export interface SubstitutionRules {
  readonly define: string | null;
  readonly concat: string | null;
  readonly escape: string | null;
}

export type Substituted =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly missing: string };

const NAME_CHARACTER = /[A-Za-z0-9_$#]/;

/**
 * Replaces `&name` and `&&name` in one line. A name may follow blanks (`a & b` reads
 * variable b), one CONCAT character after it is swallowed, and a DEFINE character
 * that no name follows stays as it is.
 */
export function substitute(
  line: string,
  rules: SubstitutionRules,
  lookup: (name: string) => string | undefined,
): Substituted {
  const { define, concat, escape } = rules;
  if (define === null || (!line.includes(define) && (escape === null || !line.includes(escape)))) {
    return { ok: true, text: line };
  }
  let text = "";
  let at = 0;
  while (at < line.length) {
    const char = line.charAt(at);
    if (char === escape) {
      text += line.charAt(at + 1);
      at += 2;
      continue;
    }
    if (char !== define) {
      text += char;
      at++;
      continue;
    }
    let start = at;
    while (line.charAt(start) === define) start++;
    while (/[ \t]/.test(line.charAt(start))) start++;
    let end = start;
    while (NAME_CHARACTER.test(line.charAt(end))) end++;
    if (end === start) {
      text += char;
      at++;
      continue;
    }
    const name = line.slice(start, end);
    const value = lookup(name.toLowerCase());
    if (value === undefined) return { ok: false, missing: name };
    text += value;
    at = concat !== null && line.charAt(end) === concat ? end + 1 : end;
  }
  return { ok: true, text };
}
