import { playoffPaths, type TeamPaths } from "@rfp/core";
import type { Db } from "@rfp/db";
import { oddsInput } from "./playoff-odds";
import { seasonSummary, standings } from "./season-pages";

const CACHE_MS = 30_000;
const CACHE_MAX = 50;
const cache = new Map<string, { at: number; value: unknown }>();

/**
 * Path to Playoffs (doc "Path to Playoffs"): each team's playoff chances as a week-by-week tree of the results that
 * decide them, as of a week of the regular season. `asOf` defaults to the latest completed week while the regular
 * season is on, else to the week before the last regular-season week; any earlier week replays the season from there.
 */
export async function seasonPlayoffPaths(db: Db, seasonId: number, asOf: number | undefined) {
  const summary = await seasonSummary(db, seasonId);
  const regularWeeks = Number(summary?.regular_season_weeks ?? 0);
  const latest = Number(summary?.last_completed_week ?? 0);
  // Weeks it can be shown as of: none played up to the week before the last regular-season week (and no further
  // than what has been played).
  const lastChoice = Math.min(latest, regularWeeks - 1);
  const weeks = Array.from({ length: Math.max(0, lastChoice + 1) }, (_, i) => i);
  const chosen = asOf === undefined ? lastChoice : Math.min(Math.max(asOf, 0), lastChoice);

  const key = `${seasonId}:${chosen}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const input = chosen >= 0 ? await oddsInput(db, seasonId, chosen) : null;
  const paths: TeamPaths[] = input ? playoffPaths(input) : [];
  // Standings as of the chosen week (empty for week 0: nobody has played).
  const table = await standings(db, seasonId, chosen > 0 ? chosen : undefined);
  const value = {
    season: summary,
    asOf: chosen,
    weeks,
    remainingWeeks: input?.weeks.map((w) => w.week) ?? [],
    medianEnabled: Boolean(summary?.median_enabled),
    playoffTeams: Number(summary?.playoff_teams ?? 0),
    teams: chosen > 0 ? table.rows : [],
    paths,
    entities: table.entities,
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), value });
  return value;
}
