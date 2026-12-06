import { NextRequest } from "next/server";
import { fetchGitHubStats, fetchCommitDays } from "@/lib/github";
import { renderErrorCard } from "@/lib/svg";
import { renderLineGraph, summarizeDays } from "@/lib/svg/linegraph";
import { resolveTheme } from "@/lib/themes/themes";
import { sanitizeUsername, sanitizeHexParam, parseFiniteFloat } from "@/lib/sanitize";
import { getCacheHeaders } from "@/lib/cache";
import type { ContributionDay } from "@/lib/types";

export const dynamic = "force-dynamic";

function clamp(num: number, min: number, max: number): number {
  return Math.min(Math.max(num, min), max);
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;

  const username = sanitizeUsername(params.get("username") ?? "");

  const theme = resolveTheme(params.get("theme") ?? "default", {
    bg: sanitizeHexParam(params.get("bg")),
    text: sanitizeHexParam(params.get("text")),
    title_color: sanitizeHexParam(params.get("title_color")),
    icon_color: sanitizeHexParam(params.get("icon_color")),
    border_color: sanitizeHexParam(params.get("border_color")),
  });

  // Anything unknown stays on GitHub's contribution calendar; `commits`
  // switches to the fork-independent series built from repository history.
  const commits = params.get("metric") === "commits";

  const days = clamp(parseInt(params.get("days") ?? "365", 10) || 365, 30, 365);
  const width = clamp(parseInt(params.get("width") ?? "830", 10) || 830, 360, 1000);
  const height = clamp(parseInt(params.get("height") ?? "250", 10) || 250, 200, 420);
  const maxRepos = clamp(parseInt(params.get("max_repos") ?? "100", 10) || 100, 1, 100);
  const borderRadius = clamp(parseFiniteFloat(params.get("border_radius"), 12), 0, 50);
  const hideBorder = params.get("hide_border") === "true";
  const hideStats = params.get("hide_stats") === "true";
  const lineColor = sanitizeHexParam(params.get("line_color"));
  const fillColor = sanitizeHexParam(params.get("fill_color"));
  const customTitle = params.get("title") ?? undefined;
  // Points (each day gets a hover title) are auto by default: on for short
  // windows, off when 365 of them would only add bytes.
  const points = params.get("points");
  const showPoints = points === "true" ? true : points === "false" ? false : undefined;

  // Commit activity fans out to a commit listing per repository, so it is
  // cached far longer than the single GraphQL call the calendar needs.
  const headers = {
    "Content-Type": "image/svg+xml",
    ...getCacheHeaders(commits ? "slow" : "activity"),
  } as const;

  if (!username) {
    return new Response(
      renderErrorCard('Missing or invalid "username" parameter.', theme),
      { status: 400, headers },
    );
  }

  try {
    let source: {
      days: ContributionDay[];
      currentStreak?: number;
      longestStreak?: number;
    };
    let extraHeaders: Record<string, string> | undefined;

    if (commits) {
      const series = await fetchCommitDays(username, maxRepos, days);
      // Repository history carries no GitHub streak figures, so the graph
      // measures its own runs over the window instead of reporting zeroes.
      source = { days: series.days };
      extraHeaders = {
        "X-Commit-Repos": `${series.repos.loaded}/${series.repos.total}`,
      };
    } else {
      const stats = await fetchGitHubStats(username);
      source = {
        days: stats.contributionDays,
        currentStreak: stats.currentStreak,
        longestStreak: stats.longestStreak,
      };
    }

    const svg = renderLineGraph(
      source.days,
      summarizeDays(source.days, source.currentStreak, source.longestStreak),
      theme,
      {
        days,
        width,
        height,
        metric: commits ? "commits" : "contributions",
        hide_border: hideBorder,
        border_radius: borderRadius,
        line_color: lineColor,
        fill_color: fillColor,
        hide_stats: hideStats,
        show_points: showPoints,
        custom_title: customTitle,
      },
    );

    return new Response(svg, {
      status: 200,
      headers: extraHeaders ? { ...headers, ...extraHeaders } : headers,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "An unexpected error occurred.";
    return new Response(renderErrorCard(message, theme), {
      status: 500,
      headers: { ...headers, ...getCacheHeaders("no-store") },
    });
  }
}
