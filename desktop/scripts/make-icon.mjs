// Renders the desktop icons from the brand SVGs in assets/ into desktop/build/.
// Run with: npm run icons (from desktop/). Re-run after any change to assets/*.svg.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import pngToIco from "png-to-ico";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.join(HERE, "..", "..", "assets");
const OUT = path.join(HERE, "..", "build");
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// Rasterize the vector once large, then downsample per size (crisper than per-size renders).
async function plate(size) {
  return sharp(await readFile(path.join(ASSETS, "sutdio-app-icon.svg")), { density: 300 })
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
}

await mkdir(OUT, { recursive: true });
const iconPngs = await Promise.all(ICO_SIZES.map(plate));
await writeFile(path.join(OUT, "icon.ico"), await pngToIco(iconPngs));
await writeFile(path.join(OUT, "icon.png"), iconPngs.at(-1)); // the 256px plate, for dev on POSIX
await writeFile(path.join(OUT, "tray-icon.png"), await plate(32)); // Windows scales to 16px
console.log(`wrote icon.ico (${ICO_SIZES.join(", ")} px), icon.png, tray-icon.png to ${OUT}`);
