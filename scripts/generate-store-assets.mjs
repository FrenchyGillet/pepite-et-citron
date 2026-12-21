// Android launcher icons, splash screens and Google Play graphics, all drawn
// from public/icon.svg. Run after changing the icon: node scripts/generate-store-assets.mjs
//
//   android/app/src/main/res/mipmap-*/  adaptive icon (foreground + background) and legacy icons
//   android/app/src/main/res/drawable*/ splash screens (black, icon centred)
//   store/graphics/                     Play icon 512×512, feature graphic 1024×500
import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const res  = join(root, "android/app/src/main/res");
const icon = readFileSync(join(root, "public/icon.svg"), "utf8");

const BG_RECT = '<rect width="512" height="512" rx="112" fill="url(#bg)"/>';
if (!icon.includes(BG_RECT)) throw new Error("icon.svg changed: update BG_RECT in this script");

const open  = icon.slice(0, icon.indexOf(">", icon.indexOf("<svg")) + 1);
const defs  = icon.slice(icon.indexOf("<defs>"), icon.indexOf("</defs>") + "</defs>".length);
const after = icon.slice(icon.indexOf(BG_RECT) + BG_RECT.length, icon.lastIndexOf("</svg>"));
// The glass shine follows the rounded corners: background only, not artwork.
const shineEnd = after.indexOf("/>", after.indexOf("<path")) + 2;
const shine    = after.slice(0, shineEnd);
const artwork  = after.slice(shineEnd);

const svg = (body, w = 512, h = 512) =>
  `${open.replace('viewBox="0 0 512 512"', `viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"`)}${defs}${body}</svg>`;

/** Centre of the gem + lemon drawing in icon.svg (it sits right of the middle). */
const ARTWORK_CENTRE = [283, 264];

/** Artwork alone, centred and scaled (adaptive icons keep it in the safe zone). */
const scaled = (s) =>
  `<g transform="translate(256 256) scale(${s}) translate(${-ARTWORK_CENTRE[0]} ${-ARTWORK_CENTRE[1]})">${artwork}</g>`;

function png(svgText, width, out) {
  mkdirSync(dirname(out), { recursive: true });
  const r = new Resvg(svgText, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: true } });
  writeFileSync(out, r.render().asPng());
  console.log(`✓ ${out.replace(root + "/", "")} (${width}px)`);
}

// ── Adaptive icon (Android 8+): 108dp layers, artwork inside the 66dp safe zone
const ADAPTIVE = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };
const LEGACY   = { mdpi: 48,  hdpi: 72,  xhdpi: 96,  xxhdpi: 144, xxxhdpi: 192 };
const background = `<rect width="512" height="512" fill="url(#bg)"/>`;
for (const [density, size] of Object.entries(ADAPTIVE)) {
  png(svg(scaled(0.82)), size, join(res, `mipmap-${density}/ic_launcher_foreground.png`));
  png(svg(background), size, join(res, `mipmap-${density}/ic_launcher_background.png`));
}
// ── Legacy icons (Android 7 and older launchers)
for (const [density, size] of Object.entries(LEGACY)) {
  png(icon, size, join(res, `mipmap-${density}/ic_launcher.png`));
  png(svg(`<clipPath id="round"><circle cx="256" cy="256" r="256"/></clipPath><g clip-path="url(#round)">${background}${shine}${artwork}</g>`),
    size, join(res, `mipmap-${density}/ic_launcher_round.png`));
}

// ── Splash screens: black, icon centred (Capacitor's sizes)
const SPLASH = {
  "drawable": [480, 320],
  "drawable-land-mdpi": [480, 320], "drawable-land-hdpi": [800, 480], "drawable-land-xhdpi": [1280, 720],
  "drawable-land-xxhdpi": [1600, 960], "drawable-land-xxxhdpi": [1920, 1280],
  "drawable-port-mdpi": [320, 480], "drawable-port-hdpi": [480, 800], "drawable-port-xhdpi": [720, 1280],
  "drawable-port-xxhdpi": [960, 1600], "drawable-port-xxxhdpi": [1280, 1920],
};
for (const [folder, [w, h]] of Object.entries(SPLASH)) {
  const side = Math.min(w, h) * 0.32;
  const body = `<rect width="${w}" height="${h}" fill="#000000"/>`
    + `<g transform="translate(${(w - side) / 2} ${(h - side) / 2}) scale(${side / 512})">${BG_RECT}${shine}${artwork}</g>`;
  png(svg(body, w, h), w, join(res, folder, "splash.png"));
}

// ── Google Play graphics
const store = join(root, "store/graphics");
// Play applies its own rounded mask: full-bleed square
png(svg(`${background}${shine}${artwork}`), 512, join(store, "icon-512.png"));
// Feature graphic 1024×500: no small text (it is cropped and resized)
const feature = `<rect width="1024" height="500" fill="#000000"/>`
  + `<g transform="translate(96 90) scale(${320 / 512})">${BG_RECT}${shine}${artwork}</g>`
  + `<text x="480" y="235" font-family="Helvetica, Arial, sans-serif" font-size="64" font-weight="800" fill="#FFFFFF">Pépite &amp; Citron</text>`
  + `<text x="482" y="300" font-family="Helvetica, Arial, sans-serif" font-size="32" font-weight="600" fill="#FFD60A">La pépite et le citron du match</text>`;
png(svg(feature, 1024, 500), 1024, join(store, "feature-graphic-1024x500.png"));
