// Regenerate the hanging sign's board art: pnpm exec node --import remix/node-tsx scripts/render-sign-face.ts
//
// The board used to be painted live from an feTurbulence grain tile plus five
// stacked box-shadows. Safari paid for that on every frame the board moved, so
// the whole face (wood, grain, border, inner/outer shadows; no text and no brass
// eyes) is baked into one 3x WebP that `.sign-face` nine-slices over the board.
// Requires ImageMagick's `convert` for the WebP encode.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

// Board size at the default 16px rem on desktop, and the transparent margins that hold the
// soft drop shadow. They stay small at the sides so the sprite never widens the page past
// the sign's right gutter (that created horizontal scroll on phones).
export const SIGN_FACE = { width: 158, height: 65, left: 8, right: 8, top: 6, bottom: 24, scale: 3 } as const;
const grain = `<svg xmlns='http://www.w3.org/2000/svg' width='240' height='120'><filter id='g'><feTurbulence type='fractalNoise' baseFrequency='0.006 0.42' numOctaves='3' seed='7'/><feColorMatrix values='0 0 0 0 0.33 0 0 0 0 0.17 0 0 0 0 0.05 0 0 0 1.1 -0.45'/></filter><rect width='100%' height='100%' filter='url(#g)'/></svg>`;
const directory = await mkdtemp(join(tmpdir(), "sign-face-"));
const browser = await chromium.launch({ headless: true });
try {
  const { width, height, left, right, top, bottom, scale } = SIGN_FACE;
  const page = await browser.newPage({ viewport: { width: left + width + right, height: top + height + bottom }, deviceScaleFactor: scale });
  await page.setContent(`<!doctype html><style>
    html,body{margin:0;background:transparent}
    .face{position:absolute;left:${left}px;top:${top}px;box-sizing:border-box;width:${width}px;height:${height}px;
      border-radius:0.4rem 0.5rem 0.45rem 0.35rem;
      background:url("data:image/svg+xml;base64,${Buffer.from(grain).toString("base64")}"),linear-gradient(178deg,#d9a065 0%,#c4874a 45%,#b07438 100%);
      background-size:240px 120px,auto;border:2px solid #6b3f1b;
      box-shadow:inset 0 2px 0 rgb(255 226 180 / 0.45),inset 0 -3px 0 rgb(70 35 10 / 0.35),inset 3px 0 6px -3px rgb(70 35 10 / 0.4),inset -3px 0 6px -3px rgb(70 35 10 / 0.4),0 12px 18px -10px rgb(40 20 5 / 0.55)}
  </style><div class="face"></div>`);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = join(directory, "face.png");
  await page.screenshot({ path: png, omitBackground: true });
  execFileSync("convert", [png, "-define", "webp:alpha-quality=100", "-define", "webp:method=6", "-quality", "92", "public/images/sign-face.webp"]);
  console.log("public/images/sign-face.webp", (await readFile("public/images/sign-face.webp")).length, "bytes");
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
