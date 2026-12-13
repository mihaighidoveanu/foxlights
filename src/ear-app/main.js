// FoxLights Ear: the app window around the listening service (src/laptop/foxlight_laptop/ear.py).
// The window starts the service, shows its page, restarts it if it ever stops, keeps the
// laptop awake, and asks before it is closed while the lights follow the music.
const { app, BrowserWindow, dialog, powerSaveBlocker, shell, Menu } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const http = require("node:http");

let win = null;
let child = null;
let serviceUrl = null;
let quitting = false;
let restarts = 0;
let logStream = null;

// a separate profile lets a developer run a second copy next to the installed app
if (process.env.FOXLIGHT_EAR_PROFILE) app.setPath("userData", process.env.FOXLIGHT_EAR_PROFILE);

if (!app.requestSingleInstanceLock()) {
  app.quit();             // one Ear per laptop: a second double-click just brings the window forward
} else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
}

/** Where the service is: bundled inside the app, or run from the source checkout while developing. */
function serviceCommand(port) {
  const args = ["--no-browser", "--exit-with-parent", "--port", String(port)];
  if (app.isPackaged) {
    const exe = process.platform === "win32" ? "foxlight-ear-service.exe" : "foxlight-ear-service";
    return { cmd: path.join(process.resourcesPath, "service", exe), args, cwd: path.join(process.resourcesPath, "service") };
  }
  const laptop = path.join(__dirname, "..", "laptop");
  const python = process.env.FOXLIGHT_PYTHON || path.join(laptop, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  return { cmd: python, args: ["-m", "foxlight_laptop.ear", ...args], cwd: laptop };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on("error", reject);
  });
}

function log(line) {
  if (!logStream) logStream = fs.createWriteStream(path.join(app.getPath("logs"), "foxlights-ear.log"), { flags: "a" });
  logStream.write(`${new Date().toISOString()} ${line}\n`);
}

function splash(title, sub) {
  if (!win) return;
  win.loadFile(path.join(__dirname, "splash.html"), { query: { t: title, s: sub || "" } });
}

async function startService() {
  const port = await freePort();
  const { cmd, args, cwd } = serviceCommand(port);
  log(`starting ${cmd} ${args.join(" ")}`);
  serviceUrl = null;
  // stdin stays an open pipe: when this app goes away, even by a crash, the pipe closes and the service quits
  child = spawn(cmd, args, { cwd, env: { ...process.env, PYTHONUNBUFFERED: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const onOutput = (data) => {
    const text = data.toString();
    for (const line of text.split(/\r?\n/)) if (line.trim()) log(line);
    const m = text.match(/FOXLIGHT_EAR_READY (\S+)/);
    if (m && win) { serviceUrl = m[1]; restarts = 0; win.loadURL(serviceUrl); }
  };
  child.stdout.on("data", onOutput);
  child.stderr.on("data", onOutput);
  child.on("error", (e) => log(`could not start the service: ${e.message}`));
  child.on("exit", (code) => {
    log(`service stopped (${code})`);
    child = null;
    serviceUrl = null;
    if (quitting) return;
    // self-repair: start it again; it starts listening by itself if it was listening before
    restarts += 1;
    splash("The Ear is getting back up...", restarts > 3 ? "It keeps stopping. If this goes on, restart the laptop." : "It stopped unexpectedly and is starting again.");
    setTimeout(startService, Math.min(10_000, 1_000 * restarts));
  });
}

/** Is it listening right now? (asks the service; false if it can't be reached) */
function isListening() {
  return new Promise((resolve) => {
    if (!serviceUrl) return resolve(false);
    http.get(`${serviceUrl}api/state`, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => { try { resolve(JSON.parse(body).running === true); } catch { resolve(false); } });
    }).on("error", () => resolve(false)).setTimeout(1500, function () { this.destroy(); resolve(false); });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 480, height: 900, minWidth: 380, minHeight: 480,
    title: "FoxLights Ear", backgroundColor: "#14110F",
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  // right-click in a text box offers Paste, for people who don't use keyboard shortcuts
  win.webContents.on("context-menu", (_e, p) => {
    if (!p.isEditable) return;
    Menu.buildFromTemplate([{ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" }, { role: "selectAll" }]).popup({ window: win });
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {     // the window only ever shows the service's own page
    if (!(serviceUrl && url.startsWith(serviceUrl)) && !url.startsWith("file:")) e.preventDefault();
  });
  win.on("close", async (e) => {
    if (quitting) return;
    e.preventDefault();
    if (await isListening()) {
      const { response } = await dialog.showMessageBox(win, {
        type: "warning", buttons: ["Keep listening", "Stop and quit"], defaultId: 0, cancelId: 0,
        message: "Stop the lights following the music?",
        detail: "The FoxLights Ear is listening. If you quit, the crowd's phones stop following the music.",
      });
      if (response !== 1) return;
    }
    quitting = true;
    app.quit();
  });
  splash("Waking up the Ear...");
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }]) : null);
  powerSaveBlocker.start("prevent-app-suspension");   // the laptop must not go to sleep during the show
  createWindow();
  startService();
});

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => { if (child) child.kill(); });
app.on("window-all-closed", () => app.quit());
