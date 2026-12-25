// Draws the app icons from electron/icon.svg and the tray icons from web/public/icon.svg. Rerun after a change of either; the PNGs are committed.
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";

const mark = readFileSync(new URL("../web/public/icon.svg", import.meta.url), "utf8");
/** The strokes alone, for a tray: one colour per state, black for macOS, which tints it. */
const strokes = (line, limit) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="2 2 28 28"><g fill="none" stroke-width="3.6" stroke-linecap="round"><path d="M6 23.5 17.5 12M20.2 9.3 23 6.5" stroke="${line}"/><path d="M26.4 5v22" stroke="${limit}"/></g></svg>`;
const tray = mark;
const trayCrit = mark.replace('fill="#28493f"', 'fill="#c8142c"').replace('stroke="#8fb4ff"', 'stroke="#ffffff"').replace('stroke="#ff6a61"', 'stroke="#ffffff"');
/** macOS draws icons on an 824 px plate inside 1024; elsewhere the plate fills the icon and casts no shadow. */
const plate = readFileSync(new URL("../electron/icon.svg", import.meta.url), "utf8");
const full = plate.replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"').replace(' filter="url(#drop)"', "");

const icons = [
  ["icon.png", full, 512], ["icon-1024.png", plate, 1024],
  ["tray.png", tray, 22], ["tray@2x.png", tray, 44], ["tray-crit.png", trayCrit, 22], ["tray-crit@2x.png", trayCrit, 44],
  ["trayTemplate.png", strokes("#000", "#000"), 16], ["trayTemplate@2x.png", strokes("#000", "#000"), 32],
];
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
for (const [name, svg, size] of icons) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  writeFileSync(new URL(`../electron/assets/${name}`, import.meta.url), await page.screenshot({ omitBackground: true }));
}
await browser.close();
