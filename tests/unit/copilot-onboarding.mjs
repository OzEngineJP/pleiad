// Copilot CLI の導線: 未インストール -> インストール -> `copilot login` の案内 -> ログイン -> 使える。
// 本物の CLI は起こさず、tests/lib/fake-copilot.mjs を公式の置き場に置く。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";

export const name = "copilot-onboarding";
export const title = "Copilot CLI はインストールからログインまで通しで案内される";

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pleiad-copilot-onb-")));
  const fake = path.join(ROOT, "tests", "lib", "fake-copilot.mjs");
  const win = process.platform === "win32";
  const home = path.join(scratch, "home");
  const localAppData = path.join(scratch, "local");
  const appData = path.join(scratch, "appdata");
  const authFile = path.join(scratch, "signed-in");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(localAppData, { recursive: true });
  await fs.mkdir(appData, { recursive: true });
  const shimDir = path.join(scratch, "vscode-shim");
  await fs.mkdir(shimDir, { recursive: true });
  const shimScript = path.join(shimDir, "copilot-shim.mjs");
  await fs.writeFile(shimScript, "console.error('GitHub Copilot CLI was not found. Run copilot in a terminal to install it.'); process.exit(127);\n");
  if (win) await fs.writeFile(path.join(shimDir, "copilot.cmd"), `@echo off\r\nnode "${shimScript}" %*\r\n`);
  else await fs.writeFile(path.join(shimDir, "copilot"), `#!/bin/sh\nexec "${process.execPath}" "${shimScript}" "$@"\n`, { mode: 0o755 });

  const hasCopilot = async (dir) => {
    for (const exe of win ? ["copilot.exe", "copilot.cmd", "copilot"] : ["copilot"]) {
      if (await fs.access(path.join(dir, exe)).then(() => true, () => false)) return true;
    }
    return false;
  };
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const pathDirs = [];
  for (const dir of (process.env[pathKey] ?? "").split(path.delimiter)) {
    if (dir && !(await hasCopilot(dir))) pathDirs.push(dir);
  }
  pathDirs.unshift(shimDir);

  const server = await startServer({
    env: {
      PLEIAD_BACKENDS: "copilot",
      PLEIAD_COPILOT_BIN: "",
      [pathKey]: pathDirs.join(path.delimiter),
      USERPROFILE: home,
      HOME: home,
      LOCALAPPDATA: localAppData,
      APPDATA: appData,
      COPILOT_HOME: path.join(scratch, "copilot-home"),
      FAKE_COPILOT_AUTH_FILE: authFile,
      PLEIAD_COPILOT_POLL_MS: "100",
      PLEIAD_COPILOT_LOGIN_MS: "10000",
    },
    dataDir: path.join(scratch, "data"),
    timeoutMs: 30_000,
  });
  const c = await open({ port: server.port, token: server.token });

  try {
    const before = await c.cmd("authStatus", { backend: "copilot" });
    t.ok("本体の無いシムだけでは未インストールとして出る", before.installed === false, JSON.stringify(before));
    t.ok("インストール先と 1 行の入れ方の案内が付く",
      String(before.installUrl).includes("copilot-cli") && typeof before.installCommand === "string" && before.installCommand.length > 0,
      JSON.stringify(before));

    const bin = win ? path.join(localAppData, "Microsoft", "WinGet", "Links") : path.join(home, ".local", "bin");
    await fs.mkdir(bin, { recursive: true });
    if (win) {
      await fs.writeFile(path.join(bin, "copilot.cmd"), `@echo off\r\nnode "${fake}" %*\r\n`);
    } else {
      await fs.writeFile(path.join(bin, "copilot"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
    }

    const installed = await c.cmd("authStatus", { backend: "copilot" });
    t.ok("シムが PATH の先でも、公式の置き場に入れた本物を選ぶ", installed.installed === true, JSON.stringify(installed));
    t.ok("見つけた直後はまだ未ログイン", installed.loggedIn === false, JSON.stringify(installed));
    if (!installed.installed) return;

    const mark = c.mark();
    const login = c.cmd("authLogin", { backend: "copilot" });
    const guidance = await c.waitFor((e) => e.type === "auth" && e.phase === "url", { ms: 10_000, from: mark });
    t.ok("`copilot login` を端末で実行する案内が出る", /\slogin$/.test(guidance.url ?? ""), JSON.stringify(guidance));
    await fs.writeFile(authFile, "ok");
    const done = await login;
    t.ok("ログインが済むと自動で終わる", done.loggedIn === true, JSON.stringify(done));

    const turn = await c.runTurn(
      { prompt: "導線", sessionId: null, cwd: ROOT, backend: "copilot", mode: "auto" },
      { ms: 60_000 },
    );
    t.ok("ログイン後はそのままターンが通る", turn.outcome === "ok", String(turn.outcome));
  } finally {
    c.close();
    await server.stop().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
