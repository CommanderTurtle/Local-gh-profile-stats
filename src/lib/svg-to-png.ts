import path from "node:path";
import { Resvg } from "@resvg/resvg-js";

const FONT_DIR = path.join(process.cwd(), "src", "assets", "fonts");
const FONT_FILES = ["NotoSans-Regular.ttf", "NotoSans-Bold.ttf"].map((name) => path.join(FONT_DIR, name));

// resvg has no CSS animations, and the card hides every stat row until its
// `fadeIn` finishes (`.row { opacity: 0; animation: fadeIn .3s forwards }`) --
// a browser runs the animation, resvg does not, so a rasterised card came out
// with its title, ring and nothing else. Deleting the animation declarations and
// the opacity they start from leaves every element where its animation would
// have ended: rows at full opacity, the progress ring at its own final dash
// offset, which resvg already reads from the attributes.
const ANIMATION_DECLARATION = /\banimation(?:-[a-z-]+)?\s*:[^;}"']+/g;
const ANIMATED_START_FRAME = /\bopacity\s*:\s*0(?![.\d])/g;

export function freezeAnimations(svg: string): string {
  return svg.replace(ANIMATION_DECLARATION, "").replace(ANIMATED_START_FRAME, "opacity: 1");
}

/**
 * Rasterise a card SVG to PNG at its own width. The hosted runtime has no
 * system fonts, so system fonts are off and Noto Sans is bundled; the card's
 * font stack ends in sans-serif, which maps to it. Without a font every
 * <text> element silently renders as nothing.
 */
export function rasteriseSvg(svg: string, width: number) {
  const resvg = new Resvg(freezeAnimations(svg), {
    fitTo: { mode: "width", value: width },
    font: {
      loadSystemFonts: false,
      fontFiles: FONT_FILES,
      defaultFontFamily: "Noto Sans",
      sansSerifFamily: "Noto Sans",
    },
  });
  return resvg.render();
}

export function svgToPng(svg: string, width: number): Uint8Array {
  return rasteriseSvg(svg, width).asPng();
}
