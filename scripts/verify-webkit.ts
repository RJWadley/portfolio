// WebKit iPhone gate: pnpm exec node --import remix/node-tsx scripts/verify-webkit.ts
//
// Safari on iPhone is the slowest environment this site ships to, and Chromium's 4x CPU
// throttle says little about it (different rasterizer, DPR 3, no CDP throttling). This
// drives the built site in Playwright's WebKit with iPhone 15 emulation (DPR 3, touch)
// and gates *work done* rather than absolute frame rates, which a shared CI machine
// cannot promise:
//   - at rest nothing is rewritten: no solver steps, no glyph or rope path writes, no
//     board transform writes (Safari repaints the whole layer for each of those);
//   - touch scrolling does not wake the solver (only the mouse ball and a held glyph
//     depend on the scroll offset) and never rewrites a glyph outline;
//   - the paid-out rope outline stays bounded however far the page is scrolled;
//   - the moving board paints no live blurred shadow, filter or SVG-filter grain;
//   - JS inside requestAnimationFrame stays bounded per frame while tapping and dragging;
//   - scrolling frames stay close to an idle frame (a relative bound, retried once).
// Frame intervals and per-frame JS are written to .verify/webkit-iphone.json.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { devices, webkit, type Browser, type Page } from "playwright";
import { startPreview } from "./preview.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  return {
    count: sorted.length,
    mean: sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1),
    p50: at(0.5),
    p95: at(0.95),
    max: sorted.at(-1) ?? 0,
  };
}

async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    const state: any = { scene: "startup", frames: {}, js: {}, writes: {}, previous: 0 };
    w.__webkitGate = state;
    const nativeFrame = w.requestAnimationFrame.bind(w);
    // Time the callbacks the app schedules, not the sampler's own.
    w.requestAnimationFrame = (callback: FrameRequestCallback) =>
      nativeFrame((now: number) => {
        const started = performance.now();
        callback(now);
        (state.js[state.scene] ??= []).push(performance.now() - started);
      });
    const sample = (now: number) => {
      if (state.previous) (state.frames[state.scene] ??= []).push(now - state.previous);
      state.previous = now;
      nativeFrame(sample);
    };
    nativeFrame(sample);
    // Count the writes Safari must repaint for: glyph and rope path data, board transform.
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target as Element;
        let kind = "";
        if (record.attributeName === "d") {
          if (target.closest(".char-glyph")) kind = "glyphPath";
          else if (target.closest(".sign-ropes")) kind = "ropePath";
        } else if (record.attributeName === "style" && target.classList?.contains("sign")) kind = "signTransform";
        else if (record.attributeName === "style" && target.classList?.contains("char")) kind = "glyphTransform";
        if (!kind) continue;
        const scene = (state.writes[state.scene] ??= {});
        scene[kind] = (scene[kind] ?? 0) + 1;
      }
    });
    const start = () => observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["d", "style"] });
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start);
  });
}
const scene = (page: Page, name: string) =>
  page.evaluate((name) => { (window as any).__webkitGate.scene = name; }, name);
const solverSteps = (page: Page) =>
  page.evaluate(() => Math.round((window as any).__portfolioPhysics.engine.timing.timestamp / (1000 / 60)));
const signRunning = (page: Page) =>
  page.evaluate(() => (window as any).__portfolioSign?.().running === true);

// Wait until the solver and board are both asleep, then return how long that took.
async function settle(page: Page, label: string, timeout = 25000) {
  const started = Date.now();
  let before = await solverSteps(page);
  while (Date.now() - started < timeout) {
    await sleep(700);
    const after = await solverSteps(page);
    if (after === before && !(await signRunning(page))) return Date.now() - started;
    before = after;
  }
  throw new Error(`${label}: solver and sign did not fall asleep within ${timeout}ms`);
}

// A momentum-style flick down the whole page and back, one scrollTo per frame.
function scrollTour(page: Page, durationMs: number) {
  return page.evaluate(async (duration) => {
    const bottom = document.documentElement.scrollHeight - innerHeight;
    await new Promise<void>((resolve) => {
      const started = performance.now();
      const step = () => {
        const t = Math.min(1, (performance.now() - started) / duration);
        scrollTo(0, bottom * (1 - Math.pow(1 - t, 2)));
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      step();
    });
    return bottom;
  }, durationMs);
}
async function syntheticTouch(page: Page, x: number, y: number, path: (i: number) => [number, number], frames: number) {
  await page.evaluate(async ({ x, y, path, frames }) => {
    const move = new Function("i", `return (${path})(i)`) as (i: number) => [number, number];
    const event = (type: string, cx: number, cy: number) =>
      new PointerEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: cx, clientY: cy,
        bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1 });
    document.elementFromPoint(x, y)!.dispatchEvent(event("pointerdown", x, y));
    for (let i = 1; i <= frames; i++) {
      await new Promise(requestAnimationFrame);
      const [dx, dy] = move(i);
      window.dispatchEvent(event("pointermove", x + dx, y + dy));
    }
    window.dispatchEvent(event("pointerup", x, y));
  }, { x, y, path: path.toString(), frames });
}

export async function verifyWebkitIphone(browser: Browser, url: string) {
  const context = await browser.newContext({ ...devices["iPhone 15"] });
  const page = await context.newPage();
  const errors: string[] = [];
  // WebKit has no real touch drag in Playwright, so the drag uses synthetic pointer events;
  // setPointerCapture on a pointer id the engine never saw throws NotFoundError.
  page.on("pageerror", (error) => {
    if (!/object can not be found here/i.test(error.message)) errors.push(error.message);
  });
  try {
    await instrument(page);
    await page.goto(url + "/");
    await page.waitForFunction(() => (window as any).__portfolioPhysics?.letters().length === 18, null, { timeout: 30000 });
    await page.waitForFunction(() => (window as any).__portfolioSign?.(), null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => devicePixelRatio), 3, "Emulates a DPR 3 iPhone");
    await scene(page, "drop");
    const dropMs = await settle(page, "entrance drop");

    // The board must not paint anything Safari re-rasterizes on every move.
    assert.equal(await page.locator(".sign .sign-face").count(), 1, "The board's baked face layer exists");
    const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth }));
    assert.ok(overflow.scrollWidth <= overflow.innerWidth, `The sign's baked face adds no horizontal scroll: ${JSON.stringify(overflow)}`);
    const paint = await page.evaluate(() => {
      const sign = document.querySelector(".sign")!, style = getComputedStyle(sign);
      const face = getComputedStyle(sign.querySelector(".sign-face")!);
      return { boxShadow: style.boxShadow, filter: style.filter, backgroundImage: style.backgroundImage,
        faceBorderImage: face.borderImageSource, faceBlendMode: face.mixBlendMode };
    });
    assert.equal(paint.boxShadow, "none", "The moving board has no live box-shadow (baked into .sign-face)");
    assert.equal(paint.filter, "none", "The moving board has no CSS filter");
    assert.ok(!/svg|gradient/.test(paint.backgroundImage), "The moving board paints no SVG-filter grain or gradient");
    assert.match(paint.faceBorderImage, /sign-face/, "The baked board face is applied");
    const faceLoaded = await page.evaluate(() => new Promise<boolean>((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image.naturalWidth > 0);
      image.onerror = () => resolve(false);
      image.src = getComputedStyle(document.querySelector(".sign-face")!).borderImageSource.replace(/^url\("?|"?\)$/g, "");
    }));
    assert.ok(faceLoaded, "The baked board face decodes");

    // Rest: no solver steps and no repaint-triggering writes at all.
    await scene(page, "rest");
    const restSteps = await solverSteps(page);
    await sleep(4000);
    assert.equal(await solverSteps(page), restSteps, "Idle solver takes no steps");

    // Touch scroll through the whole page: no wake, no glyph path writes, bounded rope.
    let scrollRun = 0, scrollStats = stats([]), restStats = stats([]);
    for (scrollRun = 0; scrollRun < 2; scrollRun++) {
      await scene(page, "settling");
      await page.evaluate(() => scrollTo(0, 0));
      await settle(page, "return to top");
      await scene(page, "rest");
      await sleep(2500);
      await scene(page, "scroll");
      const stepsBefore = await solverSteps(page);
      const bottom = await scrollTour(page, 4500);
      await scene(page, "settling");
      assert.equal(await solverSteps(page), stepsBefore, "Touch scrolling does not run the solver (no ball, no held glyph)");
      const frames = await page.evaluate(() => (window as any).__webkitGate.frames);
      scrollStats = stats(frames.scroll ?? []);
      restStats = stats(frames.rest ?? []);
      if (scrollStats.p50 <= restStats.p50 * 1.75 + 2) break;
    }
    assert.ok(scrollStats.count > 60 && restStats.count > 60, "Frame sampling covered rest and scroll");
    assert.ok(
      scrollStats.p50 <= restStats.p50 * 1.75 + 2,
      `Scrolling the page costs no more than a lightly loaded frame: scroll p50 ${scrollStats.p50.toFixed(1)}ms vs rest p50 ${restStats.p50.toFixed(1)}ms (relative bound 1.75x; retried once)`,
    );
    await settle(page, "scrolled to bottom");
    await scene(page, "rest-bottom");
    await sleep(2000);
    await scene(page, "settling");
    const rope = await page.evaluate(() => ({
      extent: (document.querySelector(".sign-ropes") as SVGSVGElement).getBBox().height,
      viewport: innerHeight,
      scroll: scrollY,
      page: document.documentElement.scrollHeight,
    }));
    assert.ok(rope.scroll > rope.viewport * 2, `The tour reached deep into the page: ${JSON.stringify(rope)}`);
    assert.ok(rope.extent <= rope.viewport * 4, `Rope outline is bounded by the viewport, not the page length: ${JSON.stringify(rope)}`);

    await page.evaluate(() => scrollTo(0, 0));
    await settle(page, "return to top before interaction");

    // Tap burst on the name, then a touch drag of another letter.
    const glyph = async (index: number) => (await page.locator(".hero-name .char").nth(index).boundingBox())!;
    await scene(page, "tap");
    const tapSteps = await solverSteps(page);
    const tapBox = await glyph(3);
    await page.touchscreen.tap(tapBox.x + tapBox.width / 2, tapBox.y + tapBox.height / 2);
    await sleep(2500);
    assert.ok((await solverSteps(page)) > tapSteps, "A tap on the name runs the solver");
    await scene(page, "settling");
    const tapSettleMs = await settle(page, "tap burst");
    await scene(page, "drag");
    const dragBox = await glyph(2);
    await syntheticTouch(page, dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2,
      (i) => [Math.sin(i / 10) * 120, i * 1.2], 90);
    await scene(page, "settling");
    const dragSettleMs = await settle(page, "touch drag");
    await scene(page, "rest-after");
    const afterSteps = await solverSteps(page);
    await sleep(3000);
    assert.equal(await solverSteps(page), afterSteps, "Solver sleeps again after tap and drag");

    const result = await page.evaluate(() => (window as any).__webkitGate);
    const js = Object.fromEntries(Object.entries(result.js as Record<string, number[]>).map(([k, v]) => [k, stats(v)]));
    const frames = Object.fromEntries(Object.entries(result.frames as Record<string, number[]>).map(([k, v]) => [k, stats(v)]));
    const writes = result.writes as Record<string, Record<string, number>>;
    for (const name of ["rest", "rest-bottom", "rest-after"])
      assert.deepEqual(writes[name] ?? {}, {}, `${name}: nothing repaint-triggering is written while idle`);
    assert.ok(!writes.scroll?.glyphPath && !writes.scroll?.glyphTransform,
      `Scrolling never rewrites a glyph outline or transform: ${JSON.stringify(writes.scroll)}`);
    assert.ok((writes.tap?.glyphPath ?? 0) > 0, "The tap actually morphed glyph outlines (the gate exercises the hot path)");
    // Per-frame JS (physics step, hull update, SVG writes, sign step/render) while interacting.
    for (const name of ["tap", "drag"]) {
      assert.ok((js[name]?.count ?? 0) > 25, `${name}: sampled frames`);
      assert.ok(js[name].p95 <= 12, `${name}: p95 rAF JS ${js[name].p95.toFixed(1)}ms must stay within 12ms (about 3x the measured WebKit cost)`);
    }
    for (const name of ["rest", "rest-bottom", "rest-after"])
      assert.ok((js[name]?.count ?? 0) <= 3, `${name}: the app schedules no animation frames while idle (${js[name]?.count})`);
    assert.deepEqual(errors, [], "WebKit iPhone run has no page errors");

    const report = { device: "iPhone 15 (WebKit, DPR 3)", dropMs, tapSettleMs, dragSettleMs, scrollRuns: scrollRun + 1, rope,
      paint, frames, js, writes };
    await mkdir(".verify", { recursive: true });
    await writeFile(".verify/webkit-iphone.json", JSON.stringify(report, null, 2));
    return report;
  } finally {
    await context.close();
  }
}

if (import.meta.main) {
  const preview = await startPreview();
  let browser: Browser | undefined;
  try {
    try {
      browser = await webkit.launch();
    } catch (error) {
      throw new Error(`WebKit is required for the iPhone gate: run \`pnpm exec playwright install webkit\`.\n${error}`);
    }
    console.log(JSON.stringify(await verifyWebkitIphone(browser, preview.url), null, 2));
  } finally {
    await browser?.close();
    await preview.close();
  }
}
