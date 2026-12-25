/** SQL*Plus message texts this engine prints. */
const SHOWN = 10;

/** `"text"`, or how a long text begins. */
const quote = (text: string) => (text.length <= SHOWN ? `"${text}"` : `beginning "${text.slice(0, SHOWN)}..."`);

export function unknownCommand(line: string): string {
  const text = line.trim();
  const code = text.length <= SHOWN ? "SP2-0042" : "SP2-0734";
  return `${code}: unknown command ${quote(text)} - rest of line ignored.`;
}

export const messages = {
  badLineNumber: "SP2-0226: Invalid line number",
  cannotOpen: (file: string) => `SP2-0310: unable to open file "${file}"`,
  cannotSpool: (file: string) => `SP2-0606: Cannot create SPOOL file "${file}"`,
  noSuchFile: "O/S Message: No such file or directory",
  noInput: "SP2-0546: User requested Interrupt or EOF detected.",
  undefinedSymbol: (name: string) => `SP2-0135: symbol ${name} is UNDEFINED`,
  defineNeedsValue: "SP2-0137: DEFINE requires a value following equal sign",
  symbolMissing: "SP2-0317: expected symbol name is missing",
  setNeedsArgument: "SP2-0545: SET command requires an argument.",
  unknownOption: (command: string, option: string) => `SP2-0158: unknown ${command} option "${option}"`,
  onOrOff: (option: string) => `SP2-0265: ${option} must be set ON or OFF`,
  outOfRange: (option: string, value: string, low: number, high: number) =>
    `SP2-0267: ${option} option ${value} out of range (${low} through ${high})`,
  tooLong: (raw: string, maximum: number) =>
    `string ${quote(raw)} is too long. maximum size is ${maximum} character${maximum === 1 ? "" : "s"}.`,
  notANumber: (option: string) => `SP2-0268: ${option} option not a valid number`,
  illegalFormat: (format: string) => `SP2-0246: Illegal FORMAT string "${format}"`,
  columnUndefined: (name: string) => `SP2-0046: COLUMN '${name}' not defined`,
  noBreak: "SP2-0015: no break(s) defined",
  breakNeedsColumn: "SP2-0017: missing column name after on keyword",
  noTimer: "SP2-0325: no timing elements to STOP",
  bindUndeclared: (name: string) => `SP2-0552: Bind variable "${name.toUpperCase()}" not declared.`,
  noBinds: "SP2-0568: No bind variables declared.",
  exitNotNumeric: (variable: string) => [
    `SP2-0584: EXIT variable "${variable}" was non-numeric`,
    "Usage: { EXIT | QUIT }  [ SUCCESS | FAILURE | WARNING | n |",
    "       <variable> | :<bindvariable> ]  [ COMMIT | ROLLBACK ]",
  ],
  whenever: (event: string) => [
    `Usage: WHENEVER ${event}`,
    "     { CONTINUE  [ COMMIT | ROLLBACK | NONE ]",
    "     | EXIT  [ SUCCESS | FAILURE | WARNING | n | <variable> | :<bindvariable> ] ",
    "             [ COMMIT | ROLLBACK ] }",
  ],
  execUsage: "Usage: EXEC[UTE] statement",
  /** Real SQL*Plus knows the command; this engine does not run it. */
  unsupported: (command: string) => `SP2-0738: Restricted command "${command}" not available`,
} as const;
