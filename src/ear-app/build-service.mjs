// Packs the Python listening service (src/laptop) into a standalone folder with PyInstaller,
// so the installed app needs no Python. Output: src/laptop/dist/foxlight-ear-service/.
// Uses src/laptop/.venv if it exists, otherwise the python on PATH (set FOXLIGHT_PYTHON to override).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const laptop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "laptop");
const win = process.platform === "win32";
const venvPy = path.join(laptop, ".venv", win ? "Scripts/python.exe" : "bin/python");
const python = process.env.FOXLIGHT_PYTHON || (existsSync(venvPy) ? venvPy : win ? "python" : "python3");

const r = spawnSync(python, ["-m", "PyInstaller", "ear.spec", "--noconfirm"], { cwd: laptop, stdio: "inherit" });
if (r.status !== 0) {
  console.error(`PyInstaller failed (${r.error?.message ?? `exit ${r.status}`}). Install it with: ${python} -m pip install -r requirements.txt pyinstaller`);
  process.exit(1);
}
console.log(`Service ready in ${path.join(laptop, "dist", "foxlight-ear-service")}`);
