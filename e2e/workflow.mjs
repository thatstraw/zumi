/**
 * End-to-end test of Zumi's core workflow against the REAL application,
 * real kernel counters and a real iperf3 server on loopback. No mock data.
 *
 * Flow: select interfaces → configure iperf3 → Start test (baseline is
 * measured first) → traffic appears on `lo` → test completes → session is
 * auto-saved with background, reconciliation and annotations.
 *
 * Prerequisites (see docs/development.md):
 *   cargo install tauri-driver --locked
 *   WebKitWebDriver   (Fedora: webkit2gtk4.1, Ubuntu: webkit2gtk-driver)
 *   npm run tauri build -- --debug --no-bundle
 *   npm i --no-save webdriverio
 * Run:  npm run e2e            (env ZUMI_E2E_SHOTS=<dir> saves screenshots)
 */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { remote } from "webdriverio";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const app = path.join(root, "src-tauri/target/debug/zumi");
const shots = process.env.ZUMI_E2E_SHOTS;
const PORT = 5400 + Math.floor(Math.random() * 400);
const dataHome = mkdtempSync(path.join(tmpdir(), "zumi-e2e-")); // isolated app database

const procs = [];
const bg = (cmd, args, env = {}) => procs.push(spawn(cmd, args, { stdio: "ignore", env: { ...process.env, ...env } }));
const cleanup = () => procs.forEach((p) => p.kill("SIGTERM"));
process.on("exit", cleanup);
bg("iperf3", ["-s", "-p", String(PORT)]);
bg(process.env.TAURI_DRIVER ?? path.join(homedir(), ".cargo/bin/tauri-driver"), [], { XDG_DATA_HOME: dataHome, WEBKIT_DISABLE_DMABUF_RENDERER: "1" });
await new Promise((r) => setTimeout(r, 1500));

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failed = true;
};

const b = await remote({
  hostname: "127.0.0.1",
  port: 4444,
  logLevel: "error",
  capabilities: { "tauri:options": { application: app }, browserName: "wry", "wdio:enforceWebDriverClassic": true },
});
const shot = async (n) => shots && b.saveScreenshot(path.join(shots, `${n}.png`));
const nav = async (label) => (await b.$(`//aside//button[normalize-space()='${label}']`)).click();
const text = () => b.execute(() => document.body.innerText);

try {
  await b.pause(2500);
  await nav("Interfaces");
  await b.pause(500);
  const rows = (await b.$$("tbody tr")).length;
  check(rows > 0, `${rows} interfaces discovered from sysfs`);
  check(!(await text()).includes("bonding_masters"), "sysfs control files are not listed as interfaces");
  const lo = await b.$("button[aria-label='Monitor lo']");
  if ((await lo.getAttribute("data-state")) !== "checked") await lo.click();

  await nav("Dashboard");
  await b.pause(500);
  await (await b.$("input[placeholder='hostname or IP']")).setValue("127.0.0.1");
  const nums = await b.$$("fieldset input[type='number']");
  await nums[0].setValue(String(PORT));
  await nums[1].setValue("10");
  await nums[2].setValue("4");
  await (await b.$("//button[normalize-space()='Start test']")).click();
  await b.pause(1000);
  check((await text()).includes("Measuring baseline"), "baseline is measured before iperf3 starts");
  await b.pause(8000);
  await shot("dashboard-running");
  const tile = await b.execute(() => [...document.querySelectorAll("span")].find((s) => s.textContent === "lo")?.closest("div.group")?.innerText ?? "");
  check(/Gbps|Mbps/.test(tile), "test traffic is visible on lo (kernel counters)");

  await b.waitUntil(async () => (await b.$("//*[normalize-space()='completed']")).isExisting(), { timeout: 40000, interval: 500 });
  check(true, "iperf3 test completed");
  await b.pause(4500);
  await shot("dashboard-completed");
  const t = await text();
  check(/test vs interface throughput/i.test(t), "payload vs interface reconciliation is shown");
  check(t.includes("Session saved"), "session auto-saved");

  await nav("Sessions");
  await b.pause(1200);
  const sessions = await b.$$("tbody tr");
  check(sessions.length === 1, "exactly one session recorded");
  await sessions[0].$("td:nth-child(2)").click();
  await b.pause(1800);
  await shot("session");
  const st = await text();
  check(st.includes("Background") && !st.includes("not recorded"), "session has a measured pre-test background");
  check(st.includes("TX share") && st.includes("RX share"), "session shows TX and RX distribution separately");

  await nav("Settings");
  await b.pause(600);
  check((await text()).includes("iperf3"), "dependency status is reported");
} catch (e) {
  check(false, e.message);
  await shot("error").catch(() => {});
} finally {
  await b.deleteSession().catch(() => {});
  cleanup();
}
console.log(failed ? "\nE2E FAILED" : "\nE2E PASSED");
process.exitCode = failed ? 1 : 0;
