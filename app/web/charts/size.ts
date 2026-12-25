import { scaleLinear } from "d3-scale";
import { useEffect, useRef, useState } from "react";
import { byteTicks } from "../lib/format.ts";

/** The width an SVG has to draw in, following its container. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const o = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A value axis that ends on a tick, with steps that suit the unit. */
export function valueAxis(lo: number, hi: number, range: [number, number], unit: string, n: number) {
  if (!/^(BYTES|GIB)/i.test(unit)) {
    const y = scaleLinear([lo, hi], range).nice(n);
    return { y, ticks: y.ticks(n) };
  }
  const ticks = byteTicks(lo, hi, n);
  return { y: scaleLinear([ticks[0]!, ticks.at(-1)!], range), ticks };
}
