import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, session, shell, Tray, utilityProcess, type MenuItemConstructorOptions, type UtilityProcess } from "electron";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerEvent } from "../shared/domain.ts";
import { PreferenceFile } from "./preferences.ts";
import type { ServerMessage, StartMessage } from "./server.ts";
import { Watch } from "./watch.ts";

const MAC = process.platform === "darwin";
const HERE = import.meta.dirname;
const icon = (name: string) => nativeImage.createFromPath(join(HERE, "assets", name));
/** The page's --bg and --ink-2 (web/styles/tokens.css): the window buttons sit on the page's own top bar. */
const CHROME = { light: { color: "#f6f7f9", symbolColor: "#41506a" }, dark: { color: "#0a0d13", symbolColor: "#a9b3c3" } };
const TITLE_BAR = 59;

const dataDir = process.env.AWRCAP_DATA_DIR ?? join(app.getPath("userData"), "data");
const preferences = new PreferenceFile(join(app.getPath("userData"), "desktop.json"));
const token = randomBytes(24).toString("base64url");

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let server: UtilityProcess | null = null;
let url = "";
let quitting = false;

const chrome = () => CHROME[nativeTheme.shouldUseDarkColors ? "dark" : "light"];
const request = (path: string, init?: RequestInit) => session.defaultSession.fetch(url + path, init);

async function signIn(): Promise<void> {
  const r = await request(`/desktop?token=${token}`);
  if (!r.ok) throw new Error(`the app's own server answered ${r.status}`);
}

const watch = new Watch({ fetch: request, signIn, changed: drawTray, event: announce });

// ---- the server -----------------------------------------------------------

function startServer(): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(join(HERE, "server.mjs"), [], { serviceName: "AWR Capacity server", stdio: "pipe" });
    const log = createWriteStream(join(app.getPath("logs"), "server.log"), { flags: "a", mode: 0o600 });
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    child.on("message", (m: ServerMessage) => {
      if (m === "closed") return;
      if ("error" in m) return reject(new Error(m.error));
      resolve(m.url);
    });
    child.on("exit", (code) => {
      server = null;
      if (quitting) return;
      reject(new Error(`the server ended with code ${code}`));
      if (url) void serverLost();
    });
    server = child;
    child.postMessage({ dataDir, port: preferences.now.port, token } satisfies StartMessage);
  });
}

async function serverLost() {
  const { response } = await dialog.showMessageBox({ type: "error", message: "The app's server has stopped", detail: `Schedules and alerts are not watched until it runs again. Its log is ${join(app.getPath("logs"), "server.log")}.`, buttons: ["Restart", "Quit"] });
  quitting = true;
  if (response === 0) app.relaunch();
  app.exit(0);
}

async function stopServer(): Promise<void> {
  const child = server;
  if (!child) return;
  await new Promise<void>((done) => {
    child.once("exit", () => done());
    setTimeout(() => {
      child.kill();
      done();
    }, 10_000);
    child.postMessage("close");
  });
}

// ---- the window -----------------------------------------------------------

/** The place it had, unless that screen is gone. */
function placement() {
  const b = preferences.now.bounds;
  const seen = b && screen.getAllDisplays().some(({ workArea: w }) => b.x < w.x + w.width - 80 && b.x + b.width > w.x + 80 && b.y >= w.y - 8 && b.y < w.y + w.height - 80);
  return seen ? b : { width: 1440, height: 920 };
}

function openWindow(path = "/") {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  const w = new BrowserWindow({
    ...placement(), minWidth: 960, minHeight: 600, show: false, title: "AWR Capacity", icon: icon("icon.png"), backgroundColor: chrome().color,
    titleBarStyle: MAC ? "hiddenInset" : "hidden", trafficLightPosition: { x: 18, y: 22 }, ...(MAC ? {} : { titleBarOverlay: { ...chrome(), height: TITLE_BAR } }),
    webPreferences: { preload: join(HERE, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window = w;
  if (preferences.now.maximized) w.maximize();
  w.once("ready-to-show", () => w.show());
  w.on("close", (e) => {
    preferences.set({ bounds: w.getNormalBounds(), maximized: w.isMaximized() });
    if (quitting || !preferences.now.keepRunning) return;
    e.preventDefault();
    w.hide();
    if (preferences.now.toldAboutTray || !Notification.isSupported()) return;
    preferences.set({ toldAboutTray: true });
    new Notification({ title: "Still running", body: "Schedules and alerts keep working in the background. Quit from the tray icon.", icon: icon("icon.png") }).show();
  });
  w.on("closed", () => {
    window = null;
    if (!quitting && !preferences.now.keepRunning) app.quit();
  });
  void w.loadURL(url + path);
}

/** Brings the window to a page of the app. */
function show(path: string) {
  const open = window !== null;
  openWindow(path);
  if (open) window?.webContents.send("navigate", path);
}

const web = (address: string) => /^(https?|mailto):/i.test(address);
app.on("web-contents-created", (_e, contents) => {
  contents.on("will-navigate", (e, to) => {
    if (to.startsWith(`${url}/`)) return;
    e.preventDefault();
    if (web(to)) void shell.openExternal(to);
  });
  contents.setWindowOpenHandler(({ url: to }) => {
    if (to.startsWith(`${url}/`)) return { action: "allow", overrideBrowserWindowOptions: { width: 1200, height: 860, icon: icon("icon.png"), autoHideMenuBar: true, titleBarStyle: "default", webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    if (web(to)) void shell.openExternal(to);
    return { action: "deny" };
  });
});

async function savePdf() {
  const w = BrowserWindow.getFocusedWindow();
  if (!w) return;
  const { filePath } = await dialog.showSaveDialog(w, { title: "Save as PDF", defaultPath: join(app.getPath("documents"), `${w.getTitle().replace(/[\\/:*?"<>|]+/g, " ").trim() || "report"}.pdf`), filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (filePath) await writeFile(filePath, await w.webContents.printToPDF({ printBackground: true, pageSize: "A4", landscape: true })).catch((e: Error) => dialog.showErrorBox("The PDF was not saved", e.message));
}

ipcMain.on("theme", (_e, theme: unknown) => {
  if (theme !== "system" && theme !== "light" && theme !== "dark") return;
  nativeTheme.themeSource = theme;
  preferences.set({ theme });
});
nativeTheme.on("updated", () => {
  window?.setBackgroundColor(chrome().color);
  if (!MAC) window?.setTitleBarOverlay({ ...chrome(), height: TITLE_BAR });
});

// ---- menu, tray, notifications ---------------------------------------------

const PLACES: [string, string][] = [["Runway", "/"], ["Alerts", "/alerts"], ["Tablespaces", "/tablespaces"], ["Workload", "/workload"], ["Jobs", "/jobs"], ["Models", "/models"], ["Reports", "/reports"], ["Schedules", "/schedules"], ["Configuration", "/configuration"]];

function buildMenu() {
  const items: MenuItemConstructorOptions[] = [
    ...(MAC ? [{ role: "appMenu" } as const] : []),
    { label: "&File", submenu: [
      { label: "New report", accelerator: "CmdOrCtrl+N", click: () => show("/reports") },
      { type: "separator" },
      { label: "Save as PDF", accelerator: "CmdOrCtrl+Shift+P", click: () => void savePdf() },
      { label: "Print", accelerator: "CmdOrCtrl+P", click: () => BrowserWindow.getFocusedWindow()?.webContents.print() },
      { type: "separator" },
      { role: "close" },
      ...(MAC ? [] : [{ label: "Quit", accelerator: "CmdOrCtrl+Q", click: () => app.quit() }]),
    ] },
    { role: "editMenu" },
    { label: "&Go", submenu: [
      ...PLACES.map(([label, path], i): MenuItemConstructorOptions => ({ label, accelerator: `CmdOrCtrl+${i + 1}`, click: () => show(path) })),
      { type: "separator" },
      { label: "Settings", accelerator: "CmdOrCtrl+,", click: () => show("/settings") },
      { label: "Back", accelerator: MAC ? "Cmd+[" : "Alt+Left", click: () => window?.webContents.navigationHistory.goBack() },
      { label: "Forward", accelerator: MAC ? "Cmd+]" : "Alt+Right", click: () => window?.webContents.navigationHistory.goForward() },
    ] },
    { label: "&View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    { role: "help", submenu: [
      { label: "Documentation", click: () => void shell.openExternal("https://davidbudac.github.io/awr-capacity-forecast/") },
      { label: "Open the data folder", click: () => void shell.openPath(dataDir) },
      { label: "Open the log folder", click: () => void shell.openPath(app.getPath("logs")) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(items));
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function drawTray() {
  if (!tray) return;
  const crit = watch.fleet.reduce((n, l) => n + l.crit, 0);
  const warn = watch.fleet.reduce((n, l) => n + l.warn, 0);
  tray.setToolTip(crit + warn === 0 ? "AWR Capacity" : `AWR Capacity: ${crit} critical, ${count(warn, "warning")}`);
  tray.setImage(icon(MAC ? "trayTemplate.png" : crit > 0 ? "tray-crit.png" : "tray.png"));
  app.setBadgeCount(crit);
  const running = [...watch.running.values()];
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open AWR Capacity", click: () => openWindow() },
    { type: "separator" },
    ...watch.fleet.map((l): MenuItemConstructorOptions => ({
      label: `${l.connection.name}: ${l.crit + l.warn === 0 ? "no open alerts" : `${l.crit} critical, ${count(l.warn, "warning")}`}`,
      click: () => {
        openWindow();
        void window?.loadURL(`${url}/alerts?connection=${l.connection.id}`);
      },
    })),
    ...(running.length ? [{ type: "separator" } as const, ...running.slice(0, 6).map((t): MenuItemConstructorOptions => ({ label: `${t.title}, ${t.state === "queued" ? "waiting" : "running"}`, click: () => show(`/tasks/${t.id}`) }))] : []),
    { type: "separator" },
    { label: "Keep running when the window is closed", type: "checkbox", checked: preferences.now.keepRunning, click: (i) => preferences.set({ keepRunning: i.checked }) },
    ...(process.platform === "linux" ? [] : [{ label: "Start when I sign in", type: "checkbox" as const, checked: app.getLoginItemSettings().openAtLogin, click: (i: Electron.MenuItem) => app.setLoginItemSettings({ openAtLogin: i.checked, args: ["--hidden"] }) }]),
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]));
}

/** Notes shown now: without a reference their click handlers are collected with them. */
const notes = new Set<Notification>();
function notify(title: string, body: string, path: string, urgent = false) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, urgency: urgent ? "critical" : "normal", ...(MAC ? {} : { icon: icon("icon.png") }) });
  notes.add(n);
  n.on("click", () => show(path));
  n.on("close", () => notes.delete(n));
  n.show();
}

/** Native notes for what the person would otherwise miss: with the window in front the page shows it itself. */
function announce(e: ServerEvent) {
  if (window?.isFocused()) return;
  if (e.type === "alert" && e.severity !== "INFO" && e.event !== "RESOLVED" && e.event !== "DEESCALATED") notify(e.title, e.message, "/alerts", e.severity === "CRIT");
  if (e.type === "task" && e.task.state === "failed") notify(`${e.task.title} failed`, e.task.error ?? "", `/tasks/${e.task.id}`, true);
  if (e.type === "task" && e.task.state === "ok" && e.task.trigger === "manual") notify(`${e.task.title} is ready`, "Click to open it.", `/tasks/${e.task.id}`);
}

// ---- lifecycle ------------------------------------------------------------

async function begin() {
  nativeTheme.themeSource = preferences.now.theme;
  // The page needs the clipboard and nothing else.
  session.defaultSession.setPermissionRequestHandler((_w, permission, allow) => allow(permission === "clipboard-sanitized-write"));
  await mkdir(app.getPath("logs"), { recursive: true });
  try {
    url = await startServer();
    await signIn();
  } catch (e) {
    dialog.showErrorBox("AWR Capacity cannot start", e instanceof Error ? e.message : String(e));
    quitting = true;
    return app.exit(1);
  }
  preferences.set({ port: Number(new URL(url).port) });
  buildMenu();
  tray = new Tray(icon(MAC ? "trayTemplate.png" : "tray.png"));
  tray.on("click", () => openWindow());
  drawTray();
  // The session lasts 14 days; the app may run longer.
  setInterval(() => void signIn().catch(() => {}), 24 * 3600_000);
  void watch.run();
  if (!process.argv.includes("--hidden")) openWindow();
}

app.setName("AWR Capacity Control Center");
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => openWindow());
  app.on("activate", () => { if (url) openWindow(); });
  app.on("window-all-closed", () => {});
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault();
    const scripts = [...watch.running.values()].filter((t) => t.state === "running");
    const go = () => {
      quitting = true;
      watch.stop();
      void stopServer().finally(() => app.exit(0));
    };
    if (scripts.length === 0) return go();
    void dialog.showMessageBox({ type: "question", message: `${count(scripts.length, "task")} still running`, detail: `${scripts.map((t) => t.title).join("\n")}\n\nReports stop with the app. Jobs that run inside the database go on.`, buttons: ["Quit", "Cancel"], defaultId: 1, cancelId: 1 }).then((r) => { if (r.response === 0) go(); });
  });
  void app.whenReady().then(begin);
}
