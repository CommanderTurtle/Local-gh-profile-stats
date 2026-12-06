// Entrance animations are part of the card language: rows cascade in, the rating
// ring sweeps to its percentage, the activity line draws itself. They live in the
// SVG's own `<style>` so the motion stays vector -- a browser renders it at any
// size, and no raster step is needed to see it.
//
// Two consumers need the *still*: @resvg/resvg-js, which has no CSS animation
// support and would otherwise show the first frame (rows invisible, empty ring),
// and anyone asking for a motion-free vector, for a host that restarts or loops
// animations. Both want the frame the animations end on, and the stylesheets are
// written so that a rewrite is enough:
//
//   - An element whose resting state IS its final state (a line already carrying
//     its final dash offset, a label that ends at full opacity) declares only
//     `from { ... }`, so the frame after the animation is its own static value.
//   - An element that rests *hidden* (`.row { opacity: 0 }`) has to name where it
//     ends -- an implicit end keyframe interpolates to that resting value, which
//     would leave it invisible forever -- so it spells out `to { opacity: 1 }`.
//     That is safe for the still: this rewrite deletes the animation and lifts the
//     hidden resting value, which is the same frame.
//
// Nothing else may name an end state, or the rewrite below would lose it.
const ANIMATION_DECLARATION = /\banimation(?:-[a-z-]+)?\s*:[^;}"']+/g;
const ANIMATED_START_FRAME = /\bopacity\s*:\s*0(?![.\d])/g;

// A draw-on states its dash contract in `pathLength` units (dasharray 1, dashoffset
// 0 -> 1), but resvg ignores pathLength and reads those numbers as user units: the
// still comes out a dotted half-line. Drop the contract on the elements that carry
// it -- `dashoffset: 0` already describes the fully drawn path -- and only there,
// because the rating ring encodes its percentage in a real dash and has no
// pathLength to normalise it.
const PATH_LENGTH_ELEMENT = /<[a-zA-Z][^>]*\bpathLength=[^>]*>/g;
const DRAW_ON_ATTRIBUTE = / (?:pathLength|stroke-dasharray|stroke-dashoffset)="[^"]*"/g;

/** Rewrite an animated SVG to the frame its animations finish on. */
export function freezeAnimations(svg: string): string {
  return svg
    .replace(PATH_LENGTH_ELEMENT, (tag) => tag.replace(DRAW_ON_ATTRIBUTE, ""))
    .replace(ANIMATION_DECLARATION, "")
    .replace(ANIMATED_START_FRAME, "opacity: 1");
}
