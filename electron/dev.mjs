// npm run app:dev: opens the Mac app on the Vite dev server (hot reload).
// It uses the dev server on port 3002 if one runs. If none runs, it starts one
// and stops only that one at the end.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEV_URL = process.env.RINGHER_DEV_URL || "http://localhost:3002";
const electronBinary = createRequire(import.meta.url)("electron");

async function isUp() {
  try {
    const response = await fetch(DEV_URL, { signal: AbortSignal.timeout(1500) });
    return response.ok && (await response.text()).includes("toolcraft-app-title");
  } catch {
    return false;
  }
}

let vite = null;
if (!(await isUp())) {
  console.log(`No dev server at ${DEV_URL}. Starting one with npm run dev.`);
  vite = spawn("npm", ["run", "dev"], { cwd: root, stdio: "inherit" });
  const deadline = Date.now() + 60000;
  while (!(await isUp())) {
    if (Date.now() > deadline || vite.exitCode !== null) {
      console.error(`The dev server did not answer at ${DEV_URL}.`);
      vite.kill("SIGTERM");
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
} else {
  console.log(`Using the dev server that already runs at ${DEV_URL}.`);
}

const electron = spawn(electronBinary, [root], {
  cwd: root,
  env: { ...process.env, RINGHER_DEV_URL: DEV_URL },
  stdio: "inherit",
});
const stop = () => {
  if (vite) vite.kill("SIGTERM");
};
process.on("SIGINT", () => electron.kill("SIGINT"));
process.on("SIGTERM", () => electron.kill("SIGTERM"));
electron.on("exit", (code) => {
  stop();
  process.exit(code ?? 0);
});
