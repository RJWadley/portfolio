// Paint A/B profiler: node --import remix/node-tsx scripts/profile-mobile-paint.ts [webkit|chromium] [variant,variant] (REPS=n). Injects each CSS/JS variant into an iPhone 15 emulation of the built site and reports scroll, tap and deep-scroll frame intervals (mean/p50/p95 of per-variant medians). Run variants interleaved; WebKit on Linux is a relative signal, not an absolute one.
import { chromium, webkit, devices } from "playwright";
import { startPreview } from "./preview.ts";

const kind = (process.argv[2] ?? "webkit") as "webkit" | "chromium";
const only = process.argv[3];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stat = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0;
  return { n: s.length, p50: +at(0.5).toFixed(1), p95: +at(0.95).toFixed(1), mean: +(s.reduce((a, b) => a + b, 0) / (s.length || 1)).toFixed(1) };
};
const variants: Record<string, string> = {
  baseline: "",
  noBackdrop: ".site-header > * { backdrop-filter:none !important; -webkit-backdrop-filter:none !important; }",
  noSign: ".sign-rig { display:none !important }",
  noSignBg: ".sign { background:linear-gradient(178deg, #d9a065 0%, #c4874a 45%, #b07438 100%) !important }",
  noSignBoxShadow: ".sign { box-shadow:none !important }",
  noSignOuterShadow: ".sign { box-shadow: inset 0 2px 0 rgb(255 226 180 / 0.45), inset 0 -3px 0 rgb(70 35 10 / 0.35) !important }",
  noSignTextShadow: ".sign { text-shadow:none !important }",
  noSignShadowBg: ".sign { box-shadow:none !important; background:#c4874a !important; text-shadow:none !important }",
  noRopes: ".sign-ropes { display:none !important }",
  noGlyphSvg: ".char-glyph { display:none !important }",
  noWillChange: ".char, .sign { will-change:auto !important }",
  noMarquee: ".marquee-track { animation:none !important }",
  noRoller: ".roller-track { animation:none !important }",
  noScale: "@@script:const d=Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype,'transform');if(d&&d.set)Object.defineProperty(CSSStyleDeclaration.prototype,'transform',{...d,set(v){d.set.call(this,String(v).replace(/scale\\([^)]*\\)/,''))}});",
  backface: ".sign { backface-visibility:hidden; -webkit-backface-visibility:hidden }",
  signTranslateZ: "@@script:const d=Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype,'transform');if(d&&d.set)Object.defineProperty(CSSStyleDeclaration.prototype,'transform',{...d,set(v){d.set.call(this,String(v)+' translateZ(0)')}});",
  freezeSign: "@@post:const st=document.querySelector('.sign').style;Object.defineProperty(st,'transform',{set(){},get(){return ''},configurable:true});",
  freezeRopes: "@@post:for(const p of document.querySelectorAll('.sign-ropes path')){p.setAttribute=function(){};}",
  containPaint: ".sign { contain: paint }",
  isolate: ".sign { isolation:isolate }",
  rigWill: ".sign-rig { will-change: transform }",
  preserve3d: ".sign-rig, .sign { transform-style: preserve-3d }",
  signOpacity: ".sign { will-change: transform, opacity; opacity: 0.999 }",
  shadowNoBlur: ".sign { box-shadow: inset 0 2px 0 rgb(255 226 180 / 0.45), inset 0 -3px 0 rgb(70 35 10 / 0.35), inset 3px 0 6px -3px rgb(70 35 10 / 0.4), inset -3px 0 6px -3px rgb(70 35 10 / 0.4), 0 6px 0 -4px rgb(40 20 5 / 0.3) !important }",
  insetNoBlur: ".sign { box-shadow: inset 0 2px 0 rgb(255 226 180 / 0.45), inset 0 -3px 0 rgb(70 35 10 / 0.35), 0 12px 18px -10px rgb(40 20 5 / 0.55) !important }",
  noInsets: ".sign { box-shadow: 0 12px 18px -10px rgb(40 20 5 / 0.55) !important }",
  noAxesAttr: "@@post:const o=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){if(n==='data-font-axes')return;return o.call(this,n,v)};",
  freezeGlyphD: "@@post:const o=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){if(n==='d'&&this.parentElement&&this.parentElement.classList.contains('char-glyph'))return;return o.call(this,n,v)};",
  glyphSvgFlat: ".char-glyph{contain:none!important}",
  shapeSpeed: ".char-glyph path{shape-rendering:optimizeSpeed}",
  glyphClip: ".char-glyph{overflow:hidden!important}",
  glyphGeom: ".char-glyph path{shape-rendering:geometricPrecision}",
  noContain: ".char-glyph{contain:none!important}",
  noHero: ".hero-name { visibility:hidden !important }",
};
const preview = await startPreview();
const browser = await (kind === "webkit" ? webkit : chromium).launch();
async function run(css: string) {
  const context = await browser.newContext({ ...devices["iPhone 15"] } as any);
  const page = await context.newPage();
  await page.addInitScript(() => {
    const st: any = { frames: [], prev: 0, on: false };
    (window as any).__f = st;
    const t = (now: number) => { if (st.prev && st.on) st.frames.push(now - st.prev); st.prev = now; requestAnimationFrame(t); };
    requestAnimationFrame(t);
  });
  if (css.startsWith("@@script:")) await page.addInitScript(css.slice(9));
  await page.goto(preview.url + "/");
  await page.waitForFunction(() => (window as any).__portfolioPhysics?.letters().length === 18, null, { timeout: 30000 });
  if (css.startsWith("@@post:")) await page.evaluate(css.slice(7));
  if (css && !css.startsWith("@@script:") && !css.startsWith("@@post:")) await page.addStyleTag({ content: css });
  await sleep(6000);
  const out: Record<string, any> = {};
  // steady oscillating scroll over the hero + first screen: wakes physics, sign, scroll handlers
  await page.evaluate(() => { (window as any).__f.on = true; (window as any).__f.frames = []; });
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const t0 = performance.now();
      const f = () => {
        const t = (performance.now() - t0) / 1000;
        scrollTo(0, 150 + 150 * Math.sin(t * 3));
        if (t < 6) requestAnimationFrame(f); else resolve();
      };
      f();
    });
  });
  out.scroll = stat(await page.evaluate(() => (window as any).__f.frames));
  await page.evaluate(() => scrollTo(0, 0));
  await sleep(4000);
  // burst taps repeatedly
  await page.evaluate(() => { (window as any).__f.frames = []; });
  const box = (await page.locator(".hero-name .char").nth(3).boundingBox())!;
  for (let i = 0; i < 3; i++) { await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); await sleep(1500); }
  out.tap = stat(await page.evaluate(() => (window as any).__f.frames));
  // deep oscillating scroll: long rope, hero offscreen
  const deep = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  await page.evaluate((deep) => { scrollTo(0, deep - 400); (window as any).__f.frames = []; }, deep);
  await sleep(1500);
  await page.evaluate(() => { (window as any).__f.frames = []; });
  await page.evaluate(async (deep) => {
    await new Promise<void>((resolve) => {
      const t0 = performance.now();
      const f = () => { const t = (performance.now() - t0) / 1000; scrollTo(0, deep - 400 + 150 * Math.sin(t * 3)); if (t < 5) requestAnimationFrame(f); else resolve(); };
      f();
    });
  }, deep);
  out.deep = stat(await page.evaluate(() => (window as any).__f.frames));
  out.deepY = deep;
  await sleep(1000);
  await context.close();
  return out;
}
const names = Object.keys(variants).filter((n) => !only || only.split(",").includes(n) || n === "baseline");
const results: Record<string, any[]> = Object.fromEntries(names.map((n) => [n, []]));
for (let i = 0; i < Number(process.env.REPS ?? 4); i++)
  for (const n of names) results[n].push(await run(variants[n]));
for (const n of names) {
  const reps = results[n];
  const med = (k: "scroll" | "tap" | "deep", f: "mean" | "p50" | "p95") => { const v = reps.map((r) => r[k][f]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  console.log(n.padEnd(18), `scroll med mean/p50/p95 ${med("scroll","mean")}/${med("scroll","p50")}/${med("scroll","p95")}`, `| tap ${med("tap","mean")}/${med("tap","p50")}/${med("tap","p95")}`, `| deep(${reps[0].deepY}) ${med("deep","mean")}/${med("deep","p50")}/${med("deep","p95")}`);
}
await browser.close();
await preview.close();
