/** An error the person can act on. `status` is the HTTP status it becomes. */
export class AppError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 502 | 503;
  readonly code: string;
  constructor(status: AppError["status"], code: string, message: string) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}
export const notFound = (what: string) => new AppError(404, "not_found", `${what} does not exist`);

/** ORA-20000..20999 raised by the suite carry the message; drop the call stack under it. */
export function oracleMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return text
    .split("\n")
    .filter((l) => !/^ORA-06512:/.test(l) && !/^Help: https:/.test(l))
    .join("\n")
    .trim();
}
