import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { sql } from "@rfp/db";
import { buildApp } from "../src/app";
import { createWorld, type World } from "./helpers";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let w: World;
let app: FastifyInstance;
let finished: number;
let regularWeeks: number;
let playoffTeams: number;

const get = async (url: string): Promise<Json> => {
  const res = await app.inject({ method: "GET", url });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body);
};

beforeAll(async () => {
  w = await createWorld();
  app = buildApp({ db: w.db });
  finished = w.fixture.seasonIds[2030]!;
  const [s] = (
    await w.db.execute<{ regular_season_weeks: number; playoff_teams: number }>(
      sql`select regular_season_weeks, playoff_teams from league_season where id = ${finished}`
    )
  ).rows;
  regularWeeks = Number(s!.regular_season_weeks);
  playoffTeams = Number(s!.playoff_teams);
});
afterAll(async () => {
  await app?.close();
  await w?.close();
});

describe("path to playoffs", () => {
  it("replays a finished season from an earlier week", async () => {
    const d = await get(`/api/seasons/${finished}/playoff-paths?week=1`);
    expect(d.asOf).toBe(1);
    expect(d.remainingWeeks).toEqual(Array.from({ length: regularWeeks - 1 }, (_, i) => i + 2));
    expect(d.teams.length).toBeGreaterThanOrEqual(4);
    expect(d.paths).toHaveLength(d.teams.length);
    // Every team's chance is an expectation of the same cut line.
    const total = d.paths.reduce((s: number, p: Json) => s + p.probability, 0);
    expect(total).toBeCloseTo(playoffTeams, 0);
    for (const p of d.paths) {
      expect(p.tree.chance).toBe(1);
      expect(p.tree.week).toBe(1);
      expect(d.entities.teamSeasons[String(p.teamId)]).toBeDefined();
    }
  });

  it("uses the records as of the chosen week, not the final ones", async () => {
    const d = await get(`/api/seasons/${finished}/playoff-paths?week=1`);
    for (const r of d.teams) expect(r.wins + r.losses + r.ties).toBeLessThanOrEqual(2); // one game (+ median)
  });

  it("defaults to the week before the last regular-season week of a finished season", async () => {
    const d = await get(`/api/seasons/${finished}/playoff-paths`);
    expect(d.asOf).toBe(regularWeeks - 1);
    expect(d.weeks).toEqual(Array.from({ length: regularWeeks }, (_, i) => i));
    expect(d.remainingWeeks).toEqual([regularWeeks]);
  });

  it("clamps a week past the regular season and can start before week 1", async () => {
    expect((await get(`/api/seasons/${finished}/playoff-paths?week=30`)).asOf).toBe(
      regularWeeks - 1
    );
    const zero = await get(`/api/seasons/${finished}/playoff-paths?week=0`);
    expect(zero.asOf).toBe(0);
    expect(zero.remainingWeeks[0]).toBe(1);
    expect(zero.paths.length).toBeGreaterThanOrEqual(4);
  });
});
