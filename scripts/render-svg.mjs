#!/usr/bin/env node
// Render the site's SVG cards locally: GitHub data in, .svg files out (default ./out).
// Nothing is asked of ghstats.dev or Vercel - the only network calls are
// api.github.com (GraphQL, authenticated) and the avatar image.
//
//   bun scripts/render-svg.mjs --list
//   bun run svg --preset hero --themes sakura --title-login --png
//   bun scripts/render-svg.mjs --username rowkavdev --themes dracula,tokyonight
//   bun scripts/render-svg.mjs --all-themes                      # every preset, one API fetch
//   bun scripts/render-svg.mjs --kinds card,langs --layout donut
//   bun scripts/render-svg.mjs --kinds profile --styles split,editorial
//   bun scripts/render-svg.mjs --kinds activity --days 365 --width 830 --height 250 --theme midnight
//   bun scripts/render-svg.mjs --kinds mini,badge,sparkline,status,status_badge,workflows,png
//   bun scripts/render-svg.mjs --repo rowkavdev/GitHub-profile-stats --kinds repo
//   bun scripts/render-svg.mjs --bg 0d1117 --text e6edf3         # palette overrides, no preset
//   bun scripts/render-svg.mjs --themes dracula --png           # also write .png previews
//
// Flags (all map onto the query parameters the matching route reads):
//   --username <login>            default: `gh api user -q .login`
//   --kinds <a,b>                 card, langs, profile, repo, activity, mini,
//                                 sparkline, workflows, badge, status,
//                                 status_badge, png
//   --themes a,b | --all-themes   colour presets for card, langs, mini, sparkline,
//                                 workflows                     (--list)
//   --styles a,b                  layout presets for profile, repo, png (--list)
//   --ptheme <name>               profile/repo palette, its own registry, not --themes
//   --type repo|profile|compact|contributions                  (profile, png)
//   --layout <layout> --max-langs 1..12                        (langs)
//   --stats <key,..>              the only rows to draw, in that order (--list)
//   --preset hero                 --stats of the landing page's eight rows
//   --title <text> --subtitle <text>
//   --title-login                 header "<login>'s GitHub Stats" even when the
//                                 profile has a display name set
//   --hide <stat,..> --hide-title --hide-border --border-radius 0..50
//   --size compact --compact-count 3|4|6 --show-emoji --alltime
//   --show-icons false --show-ring false --order <stat,..> --orgs <org,..>
//   --metric <m> --period 24h|7d --label <text> --color <hex> --style <badge>
//   --repos <n> (activity repo cap 1..100) --hide-stats --points [true|false]
//   --days <n> --width <px> --height <px> --line-color --fill-color  (sparkline)
//   --bg --text --title-color --icon-color --border-color      (card, langs, mini, sparkline)
//   --bg --text --panel --muted --accent --border              (profile, repo, png)
//   --out <dir>                   default: out      --png    also rasterise
//   --motion false                still vector: the frame the animations end on,
//                                 with the animation CSS removed (a PNG is always
//                                 that frame; motion itself stays in the SVG)
//
// Auth: GITHUB_TOKEN / GH_TOKEN / GITHUB_ACCESS_TOKEN, else `gh auth token`.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadRoute } from "../tests/helpers/route-loader.mjs";

// loadRoute resolves src/ from the working directory.
process.chdir(path.resolve(import.meta.dirname, ".."));

const { fetchGitHubStats, fetchLanguageStats, parseExtraOwners } = loadRoute("lib/github.ts");
const { renderCard, renderLanguageChart } = loadRoute("lib/svg/index.ts");
const { resolveTheme } = loadRoute("lib/themes/themes.ts");
const { sanitizeUsername, sanitizeHexParam, parseFiniteFloat } = loadRoute("lib/sanitize.ts");
const { THEME_DEFINITIONS } = loadRoute("lib/themes/configs/index.ts");
const card = loadRoute("lib/profile-card.ts");
const { LANG_CHART_LAYOUTS } = loadRoute("lib/types.ts");
const { freezeAnimations } = loadRoute("lib/svg/animation.ts");

const THEME_KEYS = THEME_DEFINITIONS.map((t) => t.key);
// The stat keys /api/card reads for ?hide= and ?order= (src/lib/svg/stats-fields.ts).
const STAT_KEYS = [
  "stars",
  "commits",
  "prs",
  "issues",
  "hours",
  "streak",
  "week",
  "trend",
  "avg",
  "active_day",
  "grade",
  "contributions",
  "repos",
  "followers",
];
// The eight rows the landing page shows (src/components/HeroCard.tsx DEMO_STATS).
const HERO_ROWS = ["stars", "commits", "prs", "streak", "trend", "avg", "grade", "contributions"];
const THEME_KINDS = ["card", "langs", "mini", "sparkline", "workflows", "activity"];
const STYLE_KINDS = ["profile", "repo", "png"];
// Kinds run through their own route handler (query string in, image out) rather
// than being re-derived here, so their option parsing cannot drift from the site.
const ROUTES = {
  activity: "app/api/activity/route.ts",
  mini: "app/api/mini/route.ts",
  sparkline: "app/api/sparkline/route.ts",
  workflows: "app/api/workflows/route.ts",
  badge: "app/api/badge/route.ts",
  status: "app/api/status/route.ts",
  status_badge: "app/api/status/badge/route.ts",
  png: "app/api/profile/png/route.tsx",
};
const ROUTE_PATH = {
  activity: "/api/activity",
  mini: "/api/mini",
  sparkline: "/api/sparkline",
  workflows: "/api/workflows",
  badge: "/api/badge",
  status: "/api/status",
  status_badge: "/api/status/badge",
  png: "/api/profile/png",
};
// Metrics each route accepts for ?metric= (src/app/api/mini/route.ts METRICS,
// src/app/api/activity/route.ts metric param and src/app/api/status/badge/route.ts).
const METRIC_KEYS = {
  activity: ["contributions", "commits"],
  mini: [
    "stars",
    "commits",
    "prs",
    "issues",
    "hours",
    "streak",
    "week",
    "followers",
    "repos",
    "contributions",
  ],
  status_badge: ["uptime", "response"],
};
const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) continue;
  const key = a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase());
  flags[key] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
}
const list = (v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);
const one = (v, d) => (typeof v === "string" ? v : d);
const bool = (v) => v === true || v === "true";
const usage = (message) => {
  console.error(`render-svg: ${message}`);
  process.exit(1);
};

if (flags.list) {
  console.log("kinds   card, langs, profile, repo, activity, mini, sparkline, workflows, badge, status, status_badge, png   (default: card)");
  console.log(`themes  ${THEME_KEYS.join(", ")}        # card, langs, mini, sparkline, workflows`);
  console.log(`pthemes ${Object.keys(card.PROFILE_THEMES).join(", ")}   # profile, repo, png`);
  console.log(`styles  ${card.PROFILE_CARD_STYLES.join(", ")}           # profile, repo, png`);
  console.log(`types   ${card.PROFILE_CARD_TYPES.join(", ")}             # profile, png`);
  console.log(`layouts ${LANG_CHART_LAYOUTS.join(", ")}   # langs`);
  console.log(`stats   ${STAT_KEYS.join(", ")}   # --stats / --hide / --order`);
  console.log(`metrics mini          ${METRIC_KEYS.mini.join(", ")}`);
  console.log(`metrics status_badge  ${METRIC_KEYS.status_badge.join(", ")}   (period: 24h|7d)`);
  console.log(`badge styles          flat, flat-square, for-the-badge, plastic, minimal   (--style)`);
  console.log("preset  hero            # the landing page's eight rows, in its order");
  process.exit(0);
}

const TOKEN_KEYS = ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_ACCESS_TOKEN"];
if (!TOKEN_KEYS.some((key) => process.env[key])) {
  let token = "";
  try {
    token = execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    usage(`no token in ${TOKEN_KEYS.join(" / ")} and \`gh auth token\` failed.`);
  }
  if (!token) usage("`gh auth token` returned nothing; run `gh auth login`.");
  process.env.GITHUB_TOKEN = token;
}

const KINDS = ["card", "langs", "profile", "repo", ...Object.keys(ROUTES)];
const kinds = list(flags.kinds || "card");
for (const kind of kinds) if (!KINDS.includes(kind)) usage(`unknown kind "${kind}" (try --list)`);

const repoArg = card.parseRepository(one(flags.repo, null));
const username = sanitizeUsername(
  one(flags.username, "") || execFileSync("gh", ["api", "user", "-q", ".login"], { encoding: "utf8" }).trim(),
);
if (!username) usage("no --username and `gh api user -q .login` gave nothing");
if (kinds.includes("repo") && !repoArg) usage("kind \"repo\" needs --repo owner/name");
const extraOwners = parseExtraOwners(one(flags.orgs, null), username);

// --stats is the whitelist form of the route's ?hide=+?order= pair; --preset hero
// applies the eight rows the landing page advertises (HeroCard.tsx DEMO_STATS).
const preset = one(flags.preset, "");
if (preset && preset !== "hero") usage(`unknown --preset "${preset}" (hero)`);
if (preset === "hero" && !flags.stats) flags.stats = HERO_ROWS.join(",");
if (flags.stats) {
  const wanted = list(flags.stats);
  for (const key of wanted) {
    if (!STAT_KEYS.includes(key)) usage(`unknown --stats key "${key}" (see --list)`);
  }
  flags.order = wanted.join(",");
  flags.hide = STAT_KEYS.filter((key) => !wanted.includes(key)).join(",");
}
for (const key of [...list(flags.hide), ...list(flags.order)]) {
  if (!STAT_KEYS.includes(key)) usage(`unknown stat key "${key}" in --hide/--order (see --list)`);
}
// The card title defaults to the profile's display name; --title-login forces the
// login form, e.g. "CommanderTurtle's GitHub Stats".
if (bool(flags.titleLogin) && typeof flags.title !== "string") flags.title = `${username}'s GitHub Stats`;

// Palette overrides mirror the routes' ?bg/&text/&title_color/... handling.
const overrides = {
  bg: sanitizeHexParam(one(flags.bg, null)),
  text: sanitizeHexParam(one(flags.text, null)),
  title_color: sanitizeHexParam(one(flags.titleColor, null)),
  icon_color: sanitizeHexParam(one(flags.iconColor, null)),
  border_color: sanitizeHexParam(one(flags.borderColor, null)),
};

const themeSweep = list(flags.themes).length
  ? list(flags.themes)
  : bool(flags.allThemes)
    ? THEME_KEYS
    : [one(flags.theme, "default")];
const styleSweep = list(flags.styles).length ? list(flags.styles) : ["github"];
const variants = {
  card: themeSweep,
  langs: themeSweep,
  mini: themeSweep,
  sparkline: themeSweep,
  workflows: themeSweep,
  activity: themeSweep,
  profile: styleSweep,
  repo: styleSweep,
  png: styleSweep,
  badge: [""],
  status: [""],
  status_badge: [""],
};

if (flags.ptheme && !Object.hasOwn(card.PROFILE_THEMES, flags.ptheme)) usage(`unknown --ptheme "${flags.ptheme}" (see --list)`);
if (flags.type && !card.PROFILE_CARD_TYPES.includes(flags.type)) usage(`unknown --type "${flags.type}" (see --list)`);
if (flags.layout && !LANG_CHART_LAYOUTS.includes(flags.layout)) usage(`unknown --layout "${flags.layout}" (see --list)`);
if (flags.metric) {
  const consumers = kinds.filter((kind) => METRIC_KEYS[kind]);
  const validSomewhere = consumers.some((kind) => METRIC_KEYS[kind].includes(flags.metric));
  if (consumers.length && !validSomewhere) {
    usage(`unknown --metric "${flags.metric}" (${consumers.map((k) => `${k}: ${METRIC_KEYS[k].join("|")}`).join("  ")})`);
  }
  for (const kind of consumers) {
    if (!METRIC_KEYS[kind].includes(flags.metric)) {
      console.error(`  note: --metric ${flags.metric} is not a ${kind} metric; that route uses its default`);
    }
  }
}
for (const kind of kinds) {
  for (const variant of variants[kind]) {
    if (THEME_KINDS.includes(kind) && !THEME_KEYS.includes(variant)) {
      usage(`unknown --themes entry "${variant}" (see --list)`);
    }
    if (STYLE_KINDS.includes(kind) && !card.PROFILE_CARD_STYLES.includes(variant)) {
      usage(`unknown --styles entry "${variant}" (see --list)`);
    }
  }
}

// One theme-independent fetch per kind, then render every requested variant.
async function avatarDataUri(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return "";
    const type = response.headers.get("content-type") || "image/png";
    return `data:${type};base64,${(await response.arrayBuffer()).toString("base64")}`;
  } catch {
    return "";
  }
}

const stats = kinds.some((k) => k === "card" || k === "profile")
  ? await fetchGitHubStats(username, bool(flags.alltime), extraOwners)
  : null;
const profileData = kinds.includes("profile")
  ? { ...stats, avatarDataUri: await avatarDataUri(stats.avatarUrl) }
  : null;
const languages = kinds.includes("langs") ? await fetchLanguageStats(username, extraOwners) : null;
let repoData = null;
if (repoArg) {
  const data = await card.fetchRepositoryCardData(repoArg.owner, repoArg.repo);
  repoData = { ...data, avatarDataUri: await avatarDataUri(data.ownerAvatarUrl) };
}

// The options each route builds out of its query string, rebuilt from flags.
const cardOptions = (themeName) => ({
  allTime: bool(flags.alltime),
  theme: themeName,
  hide_border: bool(flags.hideBorder),
  hide_title: bool(flags.hideTitle),
  hide: list(flags.hide),
  show_icons: one(flags.showIcons, "true") !== "false",
  show_ring: one(flags.showRing, "true") !== "false",
  border_radius: Math.min(Math.max(parseFiniteFloat(one(flags.borderRadius, null), 4.5), 0), 50),
  custom_title: typeof flags.title === "string" ? flags.title : undefined,
  size: one(flags.size, "default") === "compact" ? "compact" : "default",
  compact_count: [3, 4, 6].includes(parseInt(one(flags.compactCount, ""), 10))
    ? parseInt(flags.compactCount, 10)
    : 6,
  show_emoji: bool(flags.showEmoji),
  order: flags.order ? list(flags.order) : undefined,
});
const langParams = (themeName) => {
  const params = new URLSearchParams({ theme: themeName });
  if (flags.layout) params.set("layout", one(flags.layout, ""));
  if (flags.maxLangs) params.set("max_langs", flags.maxLangs);
  if (flags.hideBorder) params.set("hide_border", "true");
  if (flags.hideTitle) params.set("hide_title", "true");
  if (typeof flags.title === "string") params.set("custom_title", flags.title);
  if (flags.borderRadius) params.set("border_radius", flags.borderRadius);
  return params;
};
// profile/repo cards read a theme + style of their own, so those kinds vary by
// style and take a single --theme (or --ptheme) instead of a theme sweep.
const profileParams = (style, type) => {
  const params = new URLSearchParams({
    style,
    theme: one(flags.ptheme, "github"),
    type: one(flags.type, type),
  });
  if (flags.title) params.set("title", flags.title);
  if (flags.subtitle) params.set("subtitle", flags.subtitle);
  if (flags.showLanguages === false || one(flags.showLanguages, "") === "false") params.set("show_languages", "false");
  if (flags.showAvatar === false || one(flags.showAvatar, "") === "false") params.set("show_avatar", "false");
  for (const key of ["bg", "text"]) if (flags[key]) params.set(key, flags[key]);
  for (const key of ["panel", "muted", "accent", "border"]) if (flags[key]) params.set(key, flags[key]);
  return params;
};

// The route kinds run their own handler: query string in, image out, no HTTP
// server. LocalRequest stands in for next/server's NextRequest (and the Request
// shape the badge routes use), and the node:path entry feeds the interop the
// transpiled TypeScript emit expects.
class LocalRequest {
  constructor(url) {
    this.nextUrl = new URL(url);
    this.url = String(url);
    this.method = "GET";
    this.headers = new Headers();
  }
}
const routeMocks = { "next/server": { NextRequest: LocalRequest } };
// /api/status/badge calls /api/status over HTTP; answer it in-process.
const upstreamFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  // The route passes a URL object, so read href (URL) as well as url (Request).
  const url = typeof input === "string" ? input : (input?.href ?? input?.url ?? "");
  if (kinds.includes("status_badge") && new URL(url).pathname === "/api/status") {
    return loadRoute(ROUTES.status, routeMocks).GET(new LocalRequest(url));
  }
  return upstreamFetch(input, init);
};

// Every parameter those routes read; each route ignores what it does not use.
function routeParams(kind, variant) {
  const params = new URLSearchParams();
  const put = (value, key) => {
    if (typeof value === "string" && value !== "") params.set(key, value);
  };
  put(username, "username");
  if (repoArg) put(`${repoArg.owner}/${repoArg.repo}`, "repo");
  if (THEME_KINDS.includes(kind)) put(variant, "theme");
  if (STYLE_KINDS.includes(kind)) {
    put(variant, "style");
    put(one(flags.ptheme, "github"), "theme");
    put(one(flags.type, kind === "png" && !repoArg ? "profile" : "repo"), "type");
  } else {
    put(one(flags.style, null), "style");
  }
  put(one(flags.metric, kind === "activity" ? "contributions" : null), "metric");
  put(one(flags.period, null), "period");
  put(one(flags.repos, null), "max_repos");
  if (bool(flags.hideStats)) params.set("hide_stats", "true");
  if (flags.points === true) params.set("points", "true");
  else if (one(flags.points, "") === "false") params.set("points", "false");
  put(one(flags.label, null), "label");
  put(one(flags.color, null), "color");
  put(one(flags.days, null), "days");
  put(one(flags.width, null), "width");
  put(one(flags.height, null), "height");
  put(one(flags.maxLangs, null), "max_langs");
  put(one(flags.layout, null), "layout");
  put(one(flags.size, null), "size");
  put(one(flags.compactCount, null), "compact_count");
  put(one(flags.order, null), "order");
  put(one(flags.hide, null), "hide");
  put(one(flags.bg, null), "bg");
  put(one(flags.text, null), "text");
  put(one(flags.titleColor, null), "title_color");
  put(one(flags.iconColor, null), "icon_color");
  put(one(flags.borderColor, null), "border_color");
  put(one(flags.borderRadius, null), "border_radius");
  put(one(flags.lineColor, null), "line_color");
  put(one(flags.fillColor, null), "fill_color");
  put(one(flags.orgs, null), "orgs");
  if (bool(flags.alltime)) params.set("alltime", "true");
  if (bool(flags.hideBorder)) params.set("hide_border", "true");
  if (bool(flags.hideTitle)) params.set("hide_title", "true");
  if (typeof flags.title === "string") {
    params.set("custom_title", flags.title);
    params.set("title", flags.title);
  }
  return params;
}

async function renderRoute(kind, variant) {
  const response = await loadRoute(ROUTES[kind], routeMocks).GET(
    new LocalRequest(`http://127.0.0.1${ROUTE_PATH[kind]}?${routeParams(kind, variant)}`),
  );
  const type = response.headers.get("content-type") || "";
  // A commit line built from some of the repos is not the same claim as a
  // complete one, so the route's coverage header is worth printing.
  const coverage = response.headers.get("x-commit-repos");
  if (coverage) console.error(`  note: commit series covered ${coverage} repositories`);
  if (type.includes("json")) {
    return { status: response.status, ext: "json", text: `${JSON.stringify(await response.json(), null, 2)}\n` };
  }
  if (type.includes("png")) {
    return { status: response.status, ext: "png", bytes: new Uint8Array(await response.arrayBuffer()) };
  }
  return { status: response.status, ext: "svg", text: await response.text() };
}

function routeName(kind, variant, ext) {
  const tag = variant ? `-${variant}` : "";
  if (kind === "activity") {
    const metric = METRIC_KEYS.activity.includes(one(flags.metric, "")) ? flags.metric : "contributions";
    return `activity-${username}-${metric}${tag}.${ext}`;
  }
  if (kind === "mini") return `mini-${username}-${one(flags.metric, "stars")}${tag}.${ext}`;
  if (kind === "png") {
    return `${repoArg ? `repo-${repoArg.owner}-${repoArg.repo}` : `profile-${username}`}-${variant}.png`;
  }
  if (kind === "status_badge") {
    // That route only understands uptime|response, so ignore another kind's --metric.
    const metric = METRIC_KEYS.status_badge.includes(one(flags.metric, "")) ? flags.metric : "uptime";
    return `status-badge-${metric}-${one(flags.period, "24h")}.${ext}`;
  }
  if (kind === "badge") return `users-${one(flags.style, "flat")}.${ext}`;
  if (kind === "status") return `status.${ext}`;
  return `${kind}-${username}${tag}.${ext}`;
}

const outDir = path.resolve(one(flags.out, "out"));
mkdirSync(outDir, { recursive: true });
// Motion belongs to the vector, so a still is a vector choice too: --motion false
// rewrites the stylesheet to the frame every animation ends on. The PNG path
// already does this internally, so a preview is identical either way.
if (flags.motion && !["true", "false"].includes(flags.motion)) usage("--motion takes true or false");
const still = flags.motion === "false" ? freezeAnimations : (svg) => svg;
// Only pulls in the @resvg/resvg-js native binding when a preview is asked for.
const svgToPng = flags.png ? loadRoute("lib/svg-to-png.ts").svgToPng : null;
// lang options come straight from the same shape the route builds.
const langOptions = (params) => {
  const layout = LANG_CHART_LAYOUTS.includes(one(params.get("layout"), "")) ? params.get("layout") : "bar";
  return {
    hide_border: params.get("hide_border") === "true",
    hide_title: params.get("hide_title") === "true",
    custom_title: params.get("custom_title") ?? undefined,
    border_radius: Math.min(Math.max(parseFiniteFloat(params.get("border_radius"), 4.5), 0), 50),
    max_langs: Math.min(Math.max(parseInt(params.get("max_langs") ?? "8", 10) || 8, 1), 12),
    layout,
  };
};
const render = {
  card: (variant) => renderCard(stats, resolveTheme(variant, overrides), cardOptions(variant)),
  langs: (variant) => renderLanguageChart(languages, resolveTheme(variant, overrides), langOptions(langParams(variant))),
  profile: (variant) =>
    card.renderProfileCard(profileData, card.resolveProfileCardOptions(profileParams(variant, "profile"))),
  repo: (variant) =>
    card.renderRepositoryCard(repoData, card.resolveProfileCardOptions(profileParams(variant, "repo"))),
};

const written = [];
const record = (file, bytes, label) =>
  written.push([path.relative(process.cwd(), file), `${(bytes / 1024).toFixed(1)} KiB`, label]);
const preview = (file, svg, label) => {
  const png = file.replace(/\.[a-z]+$/, ".png");
  const bytes = svgToPng(svg, Number(svg.match(/^<svg[^>]*\bwidth="(\d+)/)?.[1] ?? 1200));
  writeFileSync(png, Buffer.from(bytes));
  record(png, bytes.length, `${label} (png)`);
};
for (const kind of kinds) {
  for (const variant of variants[kind]) {
    if (ROUTES[kind]) {
      const result = await renderRoute(kind, variant);
      const file = path.join(outDir, routeName(kind, variant, result.ext));
      if (result.ext === "svg" && !result.text.startsWith("<svg")) {
        usage(`${kind} returned no <svg> document: ${result.text.slice(0, 120)}`);
      }
      const text = result.bytes ? result.text : still(result.text);
      writeFileSync(file, result.bytes ? Buffer.from(result.bytes) : text);
      const label = variant || kind;
      record(file, result.bytes?.length ?? Buffer.byteLength(text), label);
      if (result.status !== 200) {
        const body = result.text ? result.text.replace(/<style[\s\S]*?<\/style>/g, " ") : "";
        const note = body ? ` - ${body.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 90)}` : "";
        console.error(`  ! ${path.basename(file)}: HTTP ${result.status}${note}`);
      }
      if (svgToPng && result.ext === "svg") preview(file, text, label);
      continue;
    }
    const subject = kind === "repo" ? `${repoArg.owner}-${repoArg.repo}` : username;
    const file = path.join(outDir, `${kind}-${subject}-${variant}.svg`);
    const svg = still(render[kind](variant));
    if (!svg.startsWith("<svg")) usage(`${kind}/${variant} did not produce an <svg> document`);
    writeFileSync(file, svg);
    record(file, svg.length, variant);
    if (svgToPng) preview(file, svg, variant);
  }
}
console.log(`${username}${repoArg ? ` ${repoArg.owner}/${repoArg.repo}` : ""} -> ${path.relative(process.cwd(), outDir)}/`);
for (const [file, size, variant] of written) console.log(`  ${file.padEnd(52)} ${size.padStart(8)}  ${variant}`);
