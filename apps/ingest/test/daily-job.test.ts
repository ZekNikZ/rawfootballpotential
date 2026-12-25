import { league, nflPlayerWeek, sql, type Db } from "@rfp/db";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createHandlers } from "../src/jobs/handlers";
import { RateLimiter, RawStore, hours } from "../src/lib/raw-store";
import { SleeperClient } from "../src/sleeper/client";
import { syncPlayers } from "../src/sleeper/players";
import { bootstrapSleeperSeason } from "../src/sleeper/sync";
import { FIXTURE_2030, fixtureRoute } from "../src/testing/fixture-league";
import { installFakeFetch } from "../src/testing/seed";
import { createTempDb } from "../src/testing/temp-db";

// The 2030 fixture league in week 2: week 1 complete, week 2 in progress.
const base = fixtureRoute([FIXTURE_2030]);
const route = (url: string): unknown => {
  const path = new URL(url).pathname;
  if (path.endsWith("/state/nfl"))
    return { week: 2, season: "2030", season_type: "regular", display_week: 2 };
  const body = base(url);
  return path.endsWith(`/league/${FIXTURE_2030.leagueId}`)
    ? { ...(body as object), status: "in_season" }
    : body;
};

let db: Db;
let close: () => Promise<void>;
let restore: () => void;

beforeAll(async () => {
  ({ db, close } = await createTempDb());
  ({ restore } = installFakeFetch(route));
});
afterAll(async () => {
  restore?.();
  await close?.();
});

it("the daily job and an admin recompute keep the inactive starters of completed weeks", async () => {
  const client = new SleeperClient(new RawStore(db), new RateLimiter(100_000));
  const [lg] = await db
    .insert(league)
    .values({ slug: "fx", name: "Fixture", type: "redraft" })
    .returning();
  await syncPlayers(db, client, hours(1));
  const leagueSeasonId = await bootstrapSleeperSeason(db, client, {
    leagueId: lg!.id,
    externalId: FIXTURE_2030.leagueId,
  });
  // Every player was inactive in week 1.
  const players = await db.execute<{ id: number }>(sql`select id from player`);
  await db.insert(nflPlayerWeek).values(
    players.rows.map((p) => ({
      season: 2030,
      week: 1,
      playerId: p.id,
      nflTeam: "KC",
      status: "INA",
    }))
  );

  const handlers = createHandlers({ db, client });
  const runs = [
    () => handlers.daily({}),
    () => handlers.daily({}),
    () => handlers.recompute({ leagueSeasonId, renormalize: true }),
  ];
  for (const [i, run] of runs.entries()) {
    await run();
    const { rows } = await db.execute<{ dead: number }>(sql`
      select sum(s.asleep_starters)::int dead from team_week_stats s
      join team_week tw on tw.id = s.team_week_id where tw.week = 1`);
    expect(rows[0]?.dead, `run ${i + 1}`).toBeGreaterThan(0);
  }
});
