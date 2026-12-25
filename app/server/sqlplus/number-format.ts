/** Decimal arithmetic on digit strings, so a NUMBER keeps its 40 digits. */
export interface Decimal {
  readonly negative: boolean;
  /** Significant digits without leading or trailing zeros; empty for zero. */
  readonly digits: string;
  /** Position of the decimal point: value = 0.<digits> x 10^exponent. */
  readonly exponent: number;
}

const NUMBER_TEXT = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/;

export function parseDecimal(text: string): Decimal | null {
  const match = NUMBER_TEXT.exec(text);
  if (!match || !(match[2] || match[3])) return null;
  const whole = match[2] ?? "";
  return normalise(match[1] === "-", whole + (match[3] ?? ""), whole.length + Number(match[4] ?? 0));
}

function normalise(negative: boolean, raw: string, exponent: number): Decimal {
  const leading = /^0*/.exec(raw)![0].length;
  const digits = raw.slice(leading).replace(/0+$/, "");
  return { negative, digits, exponent: digits ? exponent - leading : 0 };
}

/** Rounds half up to `count` significant digits; `count` <= 0 can still round up to one. */
function roundTo(value: Decimal, count: number): Decimal {
  if (count >= value.digits.length) return value;
  if (count < 0) return { negative: value.negative, digits: "", exponent: 0 };
  if (value.digits.charAt(count) < "5") {
    return normalise(value.negative, value.digits.slice(0, count), value.exponent);
  }
  const kept = ("0" + value.digits.slice(0, count)).split("");
  let at = kept.length - 1;
  while (kept[at] === "9") kept[at--] = "0";
  kept[at] = String(Number(kept[at]) + 1);
  return normalise(value.negative, kept.join(""), value.exponent + 1);
}

function equal(a: Decimal, b: Decimal): boolean {
  return a.digits === b.digits && a.exponent === b.exponent;
}

function plainText(value: Decimal): string {
  if (!value.digits) return "0";
  const sign = value.negative ? "-" : "";
  const { digits, exponent } = value;
  if (exponent <= 0) return `${sign}.${"0".repeat(-exponent)}${digits}`;
  if (digits.length <= exponent) return sign + digits.padEnd(exponent, "0");
  return `${sign}${digits.slice(0, exponent)}.${digits.slice(exponent)}`;
}

function exponentText(exponent: number, minDigits: number): string {
  return `E${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(minDigits, "0")}`;
}

interface Scientific {
  text: string;
  rounded: Decimal;
  /** Digits the mantissa has room for. */
  precision: number;
}

function scientific(value: Decimal, width: number): Scientific | null {
  const sign = value.negative ? "-" : "";
  let exponent = value.exponent - 1;
  // Rounding up can lengthen the exponent, which leaves room for one digit less.
  for (let attempt = 0; attempt < 2; attempt++) {
    const suffix = exponentText(exponent, 2);
    const decimals = width - sign.length - 2 - suffix.length;
    if (decimals < 1) return null;
    const rounded = roundTo(value, decimals + 1);
    if (rounded.exponent - 1 === exponent) {
      const mantissa = rounded.digits.padEnd(decimals + 1, "0");
      return {
        text: `${sign}${mantissa.charAt(0)}.${mantissa.slice(1)}${suffix}`,
        rounded,
        precision: decimals + 1,
      };
    }
    exponent = rounded.exponent - 1;
  }
  return null;
}

/** From 1E-100 down SQL*Plus shows # where the exponent does not fit, not a rounded 0. */
const LONG_EXPONENT = -99;

/** A NUMBER without a format: as many digits as `width` (NUMWIDTH) holds. */
export function formatDefault(value: Decimal, width: number): string {
  const exact = plainText(value);
  if (exact.length <= width) return exact;
  const signWidth = value.negative ? 1 : 0;
  if (value.exponent > 0) {
    if (signWidth + value.exponent <= width) {
      const decimals = Math.max(0, width - signWidth - value.exponent - 1);
      const rounded = plainText(roundTo(value, value.exponent + decimals));
      if (rounded.length <= width) return rounded;
    }
    return scientific(value, width)?.text ?? "#".repeat(width);
  }
  const precision = value.exponent + width - signWidth - 1;
  const fixed = roundTo(value, precision);
  const floating = scientific(value, width);
  if (!floating && value.exponent <= LONG_EXPONENT) return "#".repeat(width);
  if (floating && floating.precision > precision && !equal(floating.rounded, fixed)) return floating.text;
  return plainText(fixed);
}

/** BINARY_FLOAT / BINARY_DOUBLE without a format: always scientific with a three digit exponent. */
export function formatDouble(text: string, width: number): string {
  if (/inf/i.test(text)) return text.trim().startsWith("-") ? "-Inf" : "Inf";
  const value = parseDecimal(text);
  if (!value) return "Nan";
  if (!value.digits) return "0";
  const sign = value.negative ? "-" : "";
  const decimals = width - sign.length - 7;
  if (decimals < 1) return "#".repeat(width);
  const rounded = roundTo(value, decimals + 1);
  const fraction = rounded.digits.slice(1).padEnd(1, "0");
  return `${sign}${rounded.digits.charAt(0)}.${fraction}${exponentText(rounded.exponent - 1, 3)}`;
}

export interface NumberFormat {
  readonly source: string;
  readonly width: number;
  /** FM and TM models print left-aligned in their column. */
  readonly alignLeft: boolean;
  format(value: Decimal): string;
}

type Sign = "default" | "leading" | "trailing" | "minus" | "brackets";

interface Mask {
  fill: boolean;
  sign: Sign;
  dollar: boolean;
  blankZero: boolean;
  exponent: boolean;
  /** Integer positions, `9`, `0` or `,`. */
  whole: string;
  /** Decimal positions, `9` or `0`; null without a decimal point. */
  fraction: string | null;
}

const MODEL =
  /^(FM)?(S)?([$B]*)((?:[90][90,G]*)?)(?:([.D])([90]*))?(EEEE)?(S|MI|PR)?$/i;

const TRAILING_SIGN: Readonly<Record<string, Sign>> = { S: "trailing", MI: "minus", PR: "brackets" };

function parseMask(source: string): Mask | null {
  const match = MODEL.exec(source);
  if (!match || !(match[4] || match[6])) return null;
  if (match[2] && match[8]) return null;
  const flags = (match[3] ?? "").toUpperCase();
  return {
    fill: !match[1],
    sign: match[2] ? "leading" : (TRAILING_SIGN[(match[8] ?? "").toUpperCase()] ?? "default"),
    dollar: flags.includes("$"),
    blankZero: flags.includes("B"),
    exponent: Boolean(match[7]),
    whole: (match[4] ?? "").replace(/G/gi, ","),
    fraction: match[5] ? (match[6] ?? "") : null,
  };
}

const SIGN_WIDTH: Readonly<Record<Sign, number>> = {
  default: 1,
  leading: 1,
  trailing: 1,
  minus: 1,
  brackets: 2,
};

function maskWidth(mask: Mask): number {
  return (
    SIGN_WIDTH[mask.sign] +
    (mask.dollar ? 1 : 0) +
    (mask.exponent ? 1 : mask.whole.length) +
    (mask.fraction === null ? 0 : mask.fraction.length + 1) +
    (mask.exponent ? 5 : 0)
  );
}

function applySign(body: string, negative: boolean, mask: Mask): string {
  switch (mask.sign) {
    case "leading":
      return (negative ? "-" : "+") + body;
    case "trailing":
      return body + (negative ? "-" : "+");
    case "minus":
      return body + (negative ? "-" : mask.fill ? " " : "");
    case "brackets":
      return negative ? `<${body}>` : mask.fill ? ` ${body} ` : body;
    case "default":
      return negative ? `-${body}` : body;
  }
}

/** Integer digits laid over the mask, right to left. Null when they do not fit. */
function layWhole(digits: string, mask: string, hasFraction: boolean): string | null {
  const places = mask.replaceAll(",", "").length;
  if (digits.length > places) return null;
  const firstZero = mask.replaceAll(",", "").indexOf("0");
  let shown = digits.padStart(firstZero < 0 ? 0 : places - firstZero, "0");
  if (!shown && !hasFraction) shown = "0";
  let text = "";
  let taken = 0;
  for (let at = mask.length - 1; at >= 0 && taken < shown.length; at--) {
    if (mask.charAt(at) === ",") text = `,${text}`;
    else text = shown.charAt(shown.length - ++taken) + text;
  }
  return text;
}

function trimFraction(digits: string, mask: string): string {
  let keep = digits.length;
  while (keep > 0 && mask.charAt(keep - 1) === "9" && digits.charAt(keep - 1) === "0") keep--;
  return digits.slice(0, keep);
}

function formatFixed(value: Decimal, mask: Mask): string | null {
  const places = mask.fraction?.length ?? 0;
  const rounded = roundTo(value, value.exponent + places);
  if (mask.blankZero && !rounded.digits) return "";
  const shifted = rounded.exponent + places;
  const scaled = shifted > 0 ? rounded.digits.padEnd(shifted, "0") : "";
  const whole = scaled.slice(0, Math.max(0, scaled.length - places));
  const laid = layWhole(whole, mask.whole, places > 0);
  if (laid === null) return null;
  let body = laid;
  if (mask.fraction !== null) {
    const digits = scaled.slice(whole.length).padStart(places, "0");
    const shown = mask.fill ? digits : trimFraction(digits, mask.fraction);
    if (!mask.fill && !body && !shown) body = "0";
    body += `.${shown}`;
  }
  return applySign((mask.dollar ? "$" : "") + body, value.negative, mask);
}

function formatExponent(value: Decimal, mask: Mask): string {
  const places = mask.fraction?.length ?? 0;
  const point = mask.fraction === null ? "" : ".";
  if (!value.digits) return applySign(`${point}${"0".repeat(places)}E+00`, false, mask);
  const rounded = roundTo(value, places + 1);
  const digits = rounded.digits.padEnd(places + 1, "0");
  const suffix = exponentText(rounded.exponent - 1, 2);
  return applySign(digits.charAt(0) + point + digits.slice(1) + suffix, value.negative, mask);
}

const TEXT_MINIMUM_WIDTH = 64;

function textMinimum(source: string): NumberFormat {
  const format = (value: Decimal): string => {
    const plain = plainText(value);
    if (plain.length <= TEXT_MINIMUM_WIDTH) return plain;
    const digits = value.digits;
    const fraction = digits.length > 1 ? `.${digits.slice(1)}` : "";
    return `${value.negative ? "-" : ""}${digits.charAt(0)}${fraction}${exponentText(value.exponent - 1, 2)}`;
  };
  return { source, width: TEXT_MINIMUM_WIDTH, alignLeft: true, format };
}

/** Compiles a COLUMN / NUMFORMAT number model; null when it is not one this engine prints. */
export function compileNumberFormat(source: string): NumberFormat | null {
  if (/^TM9?$/i.test(source)) return textMinimum(source);
  const mask = parseMask(source);
  if (!mask) return null;
  const width = maskWidth(mask);
  const format = (value: Decimal): string => {
    const text = mask.exponent ? formatExponent(value, mask) : formatFixed(value, mask);
    return text === null || text.length > width ? "#".repeat(width) : text;
  };
  return { source, width, alignLeft: !mask.fill, format };
}
