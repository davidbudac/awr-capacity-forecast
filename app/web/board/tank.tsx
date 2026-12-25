import type { CSSProperties, ReactNode } from "react";
import { cx } from "../ui/kit.tsx";

export type TankTone = "" | "warn" | "crit";
const clamp = (v: number) => Math.min(100, Math.max(0, v));

/** A vessel: the solid part is in it now, the hatched part is on its way, the rim is the limit. */
export function Vessel({ now, then, tone = "", width, text, open, live }: { now: number | null; then?: number | null | undefined; tone?: TankTone; width?: number; text?: ReactNode; open?: boolean; live?: boolean }) {
  const level = clamp(now ?? 0);
  const next = clamp(Math.max(then ?? 0, level));
  return (
    <span className={cx("vessel", tone, open && "no-rim", (then ?? 0) >= 100 && "spills", live && "filling")} style={{ inlineSize: width, "--now": `${level}%`, "--then": `${next}%` } as CSSProperties} aria-hidden>
      {next > level && <i className="then" />}
      <i className="now" />
      {text !== undefined && <b className={level >= 26 ? "in" : "over"}>{text}</b>}
    </span>
  );
}
