// Pose frame-sequence capture for Slugfest Stars.
// Serves the built Space bundle, freezes swing/pitcher clocks via the
// __hrb.freezePose playtest hook, and shoots batter + pitcher sequences
// from judging cameras. Usage:
//   node scripts/capture-poses.mjs <outDir>
// Then montage the frames into contact sheets and LOOK at them.
import { readFile, mkdir, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "/opt/muse/assets/spaces/ts-runtime/dist/node_modules/playwright-core/index.mjs";

const BUILD = process.env.BUILD_DIR ?? "/home/hatch/workspace/ts-spaces/home-run-battle/.space-build";
const OUT = resolve(process.argv[2] ?? "captures/latest");
await mkdir(OUT, { recursive: true });

// Sandboxed Chromium cannot reach a host loopback server, so inline
// the whole bundle (JS + CSS + logo) into one file it can read.
// The profile action fetch fails on file:// and the app falls back
// to the default slugger — exactly what pose judging wants.
const assets = await readdir(join(BUILD, "assets"));
const jsName = assets.find((a) => a.endsWith(".js"));
const cssName = assets.find((a) => a.endsWith(".css"));
const logoName = assets.find((a) => a.endsWith(".webp"));
let js = await readFile(join(BUILD, "assets", jsName), "utf8");
const css = await readFile(join(BUILD, "assets", cssName), "utf8");
if (logoName) {
  const logo64 = (await readFile(join(BUILD, "assets", logoName))).toString("base64");
  js = js.split(logoName).join(`data:image/webp;base64,${logo64}`);
  js = js.replaceAll("./assets/data:", "data:").replaceAll("assets/data:", "data:");
}
for (const glbName of assets.filter((a) => a.endsWith(".glb"))) {
  const glb64 = (await readFile(join(BUILD, "assets", glbName))).toString("base64");
  js = js.split(glbName).join(`data:model/gltf-binary;base64,${glb64}`);
  js = js.replaceAll("./assets/data:", "data:").replaceAll("assets/data:", "data:");
}
js = js.replaceAll("</script", "<\\/script");
const harness = join(OUT, "_harness.html");
await writeFile(harness, `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,"><style>${css}</style></head>
<body><div data-generated-space-root=""></div>
<script type="module">${js}</script></body></html>`);

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const policyPath = "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt";
const policy = readFileSync(policyPath);
const browser = await chromium.launch({
  executablePath: "/opt/hatch/bin/hatch-chromium-sandbox",
  chromiumSandbox: true,
  args: [
    "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage",
    `--hatch-sandbox-read=${OUT}`,
    `--hatch-webgl-allowed-domains-file=${policyPath}`,
    `--hatch-webgl-allowed-domains-sha256=${createHash("sha256").update(policy).digest("hex")}`,
  ],
});
const page = await browser.newPage({ viewport: { width: 440, height: 440 } });
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
await page.goto(`file://${harness}`, { waitUntil: "load" });
await page.waitForFunction(() => window.__hrb?.freezePose, null, { timeout: 180000 });
await page.waitForTimeout(2500);
// Hide every DOM overlay; judge the 3D only.
await page.evaluate(() => {
  document.querySelectorAll("body *").forEach((el) => {
    if (el.tagName !== "CANVAS" && !el.querySelector?.("canvas")) el.style.visibility = "hidden";
  });
});

async function shot(name, freeze) {
  if (process.env.ONLY && !process.env.ONLY.split(",").some((k) => name.includes(k))) return;
  await page.evaluate((f) => window.__hrb.freezePose(f), freeze);
  await page.waitForTimeout(260); // pitcher smoothing + camera cut settle
  await page.screenshot({ path: join(OUT, `${name}.png`), timeout: 60000, animations: "disabled", caret: "hide" });
  console.log("shot", name);
}

// Batter swing: stance -> load -> stride -> lag -> slot -> contact ->
// extension -> follow-through -> settle. Side profile + hero back view.
const swingTimes = [
  ["stance", -1], ["load", 0.03], ["stride", 0.055], ["lag", 0.08],
  ["slot", 0.095], ["contact", 0.11], ["extend", 0.17], ["follow", 0.3],
  ["settle", 0.62],
];
for (const [label, t] of swingTimes) {
  await shot(`batter-side-${label}`, { swingT: t, pitcherT: -1, camera: "captureBatterSide" });
}
for (const [label, t] of swingTimes) {
  await shot(`batter-back-${label}`, { swingT: t, pitcherT: -1, camera: "captureBatterBack" });
}
await shot("batter-grip-stance", { swingT: -1, pitcherT: -1, camera: "grip" });
await shot("batter-grip-contact", { swingT: 0.11, pitcherT: -1, camera: "grip" });

// Pitcher delivery: set -> rocker -> leg lift -> balance -> stride ->
// release -> follow-through -> recover. Side + batter's-eye front.
const pitchTimes = [
  ["set", 0.0], ["rock", 0.16], ["lift", 0.38], ["balance", 0.47],
  ["break", 0.515], ["stride", 0.56], ["release", 0.62], ["follow", 0.9], ["recover", 1.4],
];
for (const [label, t] of pitchTimes) {
  await shot(`pitcher-side-${label}`, { swingT: -1, pitcherT: t, camera: "capturePitcherSide", pitcher: "ace" });
}
for (const [label, t] of pitchTimes) {
  await shot(`pitcher-front-${label}`, { swingT: -1, pitcherT: t, camera: "capturePitcherFront", pitcher: "ace" });
}
// Every delivery style, key frames, side + front.
for (const style of ["southpaw", "sidewinder", "flamethrower", "knuckler", "veteran"]) {
  for (const [label, t] of [["lift", 0.38], ["release", 0.62], ["follow", 0.9]]) {
    await shot(`pitcher-${style}-side-${label}`, { swingT: -1, pitcherT: t, camera: "capturePitcherSide", pitcher: style });
  }
  await shot(`pitcher-${style}-front-release`, { swingT: -1, pitcherT: 0.62, camera: "capturePitcherFront", pitcher: style });
}

await shot("batter-front-present", { swingT: -1, pitcherT: -1, camera: "captureBatterFront" });
await shot("crowd-stands", { swingT: -1, pitcherT: -1, camera: "captureCrowd", time: 6.2 });
// Ball-vs-crowd scale evidence: batted ball frozen descending into
// the seats, flight camera — same read as the user's screenshot.
await shot("ball-in-crowd", { swingT: 0.3, pitcherT: -1, camera: "flight", time: 6.2, flightBall: { x: 26, y: 13.5, z: 112 } });
await shot("ball-over-wall", { swingT: 0.3, pitcherT: -1, camera: "flight", time: 6.2, flightBall: { x: 8, y: 16, z: 96 } });
await shot("menu-hero", { swingT: -1, pitcherT: -1, camera: "menu", time: 2.4 });
await shot("scale-lineup", { swingT: -1, pitcherT: -1, camera: "captureScale", time: 2.4 });
// UI + missed-ball course, with overlays visible.
if (!process.env.ONLY || process.env.ONLY.includes("outfit")) {
await page.reload({ waitUntil: "load" });
await page.waitForFunction(() => window.__hrb?.freezePose, null, { timeout: 180000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: join(OUT, "ui-menu.png"), timeout: 120000 });
// Render-set outfit previews + back print flush check.
for (const id of ["jersey-dragon", "jersey-planet", "jersey-wavecrest", "bat-bamboo", "bat-lava"]) {
  await page.evaluate((i) => window.__hrb.previewItem(i), id);
  await page.waitForTimeout(1400);
  await page.screenshot({ path: join(OUT, `outfit-${id}.png`), timeout: 120000 });
  console.log("outfit", id);
}
await page.evaluate(() => { window.__hrb.previewItem("jersey-dragon"); window.__hrb.setView(1.15, 0, Math.PI, 0, 0.1); });
await page.waitForTimeout(1400);
await page.screenshot({ path: join(OUT, "outfit-back-print.png"), timeout: 120000 });
if (!process.env.ONLY) {
await page.evaluate(() => window.__hrb.result());
await page.waitForTimeout(900);
await page.screenshot({ path: join(OUT, "ui-result.png"), timeout: 120000 });
await page.evaluate(() => { window.__hrb.menu(); window.__hrb.start("training"); });
for (let i = 0; i < 16; i++) {
  await page.waitForTimeout(700);
  const st = await page.evaluate(() => window.__hrb.state());
  await page.screenshot({ path: join(OUT, `miss-${String(i).padStart(2, "0")}-${st.phase}.png`) , timeout: 120000 });
  console.log("miss", i, st.phase);
  if (st.phase === "between" && i > 4) break;
}
}
}
await browser.close();
console.log("done ->", OUT);
