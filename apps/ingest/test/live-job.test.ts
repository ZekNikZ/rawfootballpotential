import { league, ne, nflPlayerWeek, rawPayload, sql, type Db } from "@rfp/db";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { deriveSeason } from "../src/derive/derive";
import { createHandlers } from "../src/jobs/handlers";
import { RateLimiter, RawStore, hours } from "../src/lib/raw-store";
import { fillPlayerWeeks } from "../src/nfl/reference";
import { SleeperClient } from "../src/sleeper/client";
import { syncPlayers } from "../src/sleeper/players";
import { bootstrapSleeperSeason } from "../src/sleeper/sync";
import { FIXTURE_2030, fixtureRoute } from "../src/testing/fixture-league";
import { installFakeFetch } from "../src/testing/seed";
import { createTempDb } from "../src/testing/temp-db";

// The 2030 fixture league, whose championship is played in week 5, with a movable NFL clock.
const sleeper = { week: 5, seasonType: "regular", leagueStatus: "in_season", extraPoints: 0 };
const base = fixtureRoute([FIXTURE_2030]);
const route = (url: string): unknown => {
  const path = new URL(url).pathname;
  if (path.endsWith("/state/nfl"))
    return { week: sleeper.week, season: "2030", season_type: sleeper.seasonType };
  const body = base(url);
  if (path.endsWith(`/league/${FIXTURE_2030.leagueId}`))
    return { ...(body as object), status: sleeper.leagueStatus };
  if (path.endsWith("/matchups/5"))
    return (body as { points: number }[]).map((e) => ({
      ...e,
      points: e.points + sleeper.extraPoints,
    }));
  return body;
};

let db: Db;
let handlers: ReturnType<typeof createHandlers>;
let close: () => Promise<void>;
let restore: () => void;

/** Everything Sleeper has cached expires, as it would between two real runs. */
const later = () => db.delete(rawPayload);

const weeks = async () => {
  const teams = await db.execute(sql`
    select tw.week, ts.name, tw.points::float8 points, tw.result, tw.margin::float8 margin, tw.is_final
    from team_week tw join team_season ts on ts.id = tw.team_season_id order by 1, 2`);
  const players = await db.execute<{ n: number; nfl: number }>(sql`
    select count(*)::int n, count(pw.nfl_team)::int nfl
    from player_week pw`);
  return { teams: teams.rows, players: players.rows[0]! };
};
const seasonStatus = async () =>
  (await db.execute<{ status: string }>(sql`select status from league_season`)).rows[0]!.status;

beforeAll(async () => {
  ({ db, close } = await createTempDb());
  ({ restore } = installFakeFetch(route));
  const client = new SleeperClient(new RawStore(db), new RateLimiter(100_000));
  handlers = createHandlers({ db, client });
  const [lg] = await db
    .insert(league)
    .values({ slug: "fx", name: "Fixture", type: "redraft" })
    .returning();
  await syncPlayers(db, client, hours(1));
  await bootstrapSleeperSeason(db, client, { leagueId: lg!.id, externalId: FIXTURE_2030.leagueId });
  const players = await db.execute<{ id: number }>(sql`select id from player`);
  await db.insert(nflPlayerWeek).values(
    [1, 2, 3, 4, 5].flatMap((week) =>
      players.rows.map((p) => ({
        season: 2030,
        week,
        playerId: p.id,
        nflTeam: "KC",
        status: "ACT",
      }))
    )
  );
});
beforeEach(async () => {
  Object.assign(sleeper, {
    week: 5,
    seasonType: "regular",
    leagueStatus: "in_season",
    extraPoints: 0,
  });
  await later();
  await db.execute(sql`update league_season set status = 'in_season'`);
});
afterAll(async () => {
  restore?.();
  await close?.();
});

/** NFL week 6 has begun and the jobs of the days between have finished the championship week. */
async function finishWeek5() {
  sleeper.week = 6;
  await handlers.daily({});
  await fillPlayerWeeks(db, 2030);
  const { rows } = await db.execute<{ id: number }>(sql`select id from league_season`);
  await deriveSeason(db, rows[0]!.id);
  const finished = await weeks();
  expect(finished.teams).toContainEqual(
    expect.objectContaining({ week: 5, name: "Team 3", result: "W", margin: 20, is_final: true })
  );
  expect(finished.players.nfl).toBe(finished.players.n);
  await later();
  return finished;
}

it("live updates the week in progress, the championship week included", async () => {
  await handlers.live({});
  const before = await weeks();
  expect(before.teams).toHaveLength(6);
  expect(before.players.n).toBeGreaterThan(0);
  await later();
  sleeper.extraPoints = 3;
  await handlers.live({});
  const after = await weeks();
  expect(after.teams.map((t) => t.points)).toEqual(before.teams.map((t) => Number(t.points) + 3));
  expect(after.teams.every((t) => t.is_final === false)).toBe(true);
  expect(after.players.nfl).toBe(after.players.n);
});

it("live leaves the finished championship week alone once the NFL is past it", async () => {
  const finished = await finishWeek5();
  await handlers.live({});
  expect(await weeks()).toEqual(finished);
});

it("live rewrites no week in the off-season", async () => {
  const finished = await finishWeek5();
  Object.assign(sleeper, { week: 1, seasonType: "off" });
  await handlers.live({});
  expect(await weeks()).toEqual(finished);
});

it("the sync that closes the season fetches the championship scores again", async () => {
  await handlers.live({});
  Object.assign(sleeper, { week: 6, leagueStatus: "complete", extraPoints: 3 });
  // Only the scores are still cached, from the last live run of the night before.
  await db.delete(rawPayload).where(ne(rawPayload.endpoint, "league/matchups"));
  await handlers.daily({});
  expect((await weeks()).teams).toContainEqual(
    expect.objectContaining({ week: 5, name: "Team 3", points: 128, result: "W" })
  );
});

it("when live is the first to see the league complete, the daily job still closes the season", async () => {
  await handlers.live({});
  await later();
  Object.assign(sleeper, { week: 5, leagueStatus: "complete" });
  await handlers.live({});
  expect(await seasonStatus()).not.toBe("complete");
  await handlers.daily({});
  expect(await seasonStatus()).toBe("complete");
  expect((await weeks()).teams).toContainEqual(
    expect.objectContaining({ week: 5, name: "Team 3", result: "W", margin: 20, is_final: true })
  );
});
