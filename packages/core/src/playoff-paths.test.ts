import { describe, expect, it } from "vitest";
import { playoffOdds, type OddsInput } from "./playoff-odds";
import { playoffPaths, type PathNode } from "./playoff-paths";

const teamsOf = (ids: number[], mean = 100, sd = 20) => ids.map((id) => ({ id, mean, sd }));

const walk = (n: PathNode, f: (n: PathNode) => void) => {
  f(n);
  n.children.forEach((c) => walk(c, f));
};

const sixTeams: OddsInput = {
  teams: [1, 2, 3, 4, 5, 6].map((id) => ({ id, wins: 10 - id, pf: 900 + id * 7 })),
  weeks: [
    {
      week: 12,
      games: [
        [1, 2],
        [3, 4],
        [5, 6],
      ],
      teams: teamsOf([1, 2, 3, 4, 5, 6]),
    },
    {
      week: 13,
      games: [
        [1, 3],
        [2, 5],
        [4, 6],
      ],
      teams: teamsOf([1, 2, 3, 4, 5, 6]),
    },
  ],
  medianEnabled: true,
  playoffTeams: 3,
  sims: 4000,
  seed: 7,
};

describe("playoffPaths", () => {
  it("starts every tree at the same chance as playoffOdds", () => {
    const odds = new Map(playoffOdds(sixTeams).map((o) => [o.teamId, o]));
    for (const p of playoffPaths(sixTeams)) {
      const o = odds.get(p.teamId)!;
      expect(p.probability).toBe(o.probability);
      expect(p.tree.chance).toBe(1);
      if (!o.clinched && !o.eliminated) expect(p.tree.inChance).toBeCloseTo(o.probability, 10);
      expect(p.tree.week).toBe(11);
    }
  });

  it("splits each branch into alternatives that add up to it, ordered most likely first", () => {
    for (const p of playoffPaths(sixTeams)) {
      walk(p.tree, (n) => {
        if (n.children.length === 0) return;
        expect(n.children.reduce((s, c) => s + c.chance, 0)).toBeCloseTo(n.chance, 10);
        const made = n.children.reduce((s, c) => s + c.chance * c.inChance, 0);
        expect(made).toBeCloseTo(n.chance * n.inChance, 10);
        for (let i = 1; i < n.children.length; i++)
          expect(n.children[i - 1]!.chance).toBeGreaterThanOrEqual(n.children[i]!.chance);
        for (const c of n.children) {
          expect(c.week).toBeGreaterThan(n.week);
          expect(c.conditions.length).toBeGreaterThan(0);
        }
      });
    }
  });

  it("finds the one game that decides a race, with the team's own result first", () => {
    // One week left, two spots, no median. Team 1 is in. Team 2 (5 wins) and team 3 (5 wins) play each other for the
    // last spot; team 4 cannot catch up. The winner of 2-3 gets in.
    const out = playoffPaths({
      teams: [
        { id: 1, wins: 8, pf: 1000 },
        { id: 2, wins: 5, pf: 900 },
        { id: 3, wins: 5, pf: 950 },
        { id: 4, wins: 2, pf: 800 },
      ],
      weeks: [
        {
          week: 14,
          games: [
            [2, 3],
            [1, 4],
          ],
          teams: teamsOf([1, 2, 3, 4]),
        },
      ],
      medianEnabled: false,
      playoffTeams: 2,
      sims: 2000,
    });
    const two = out.find((p) => p.teamId === 2)!;
    expect(two.tree.children).toHaveLength(2);
    for (const c of two.tree.children) {
      expect(c.week).toBe(14);
      expect(c.conditions).toHaveLength(1);
      const cond = c.conditions[0]!;
      expect(cond.kind).toBe("game");
      if (cond.kind === "game") expect(cond.winner === 2 ? c.inChance : 1 - c.inChance).toBe(1);
    }
    expect(out.find((p) => p.teamId === 1)!.tree.children).toHaveLength(0);
    expect(out.find((p) => p.teamId === 4)!.tree.children).toHaveLength(0);
  });

  it("decides a dead heat on record by points for", () => {
    // Teams 2 and 3 play each other and always score exactly 100: a tied game, so they stay level on record and team 2
    // (30 ahead on PF) takes the last spot every time.
    const out = playoffPaths({
      teams: [
        { id: 1, wins: 9, pf: 1000 },
        { id: 2, wins: 5, pf: 930 },
        { id: 3, wins: 5, pf: 900 },
        { id: 4, wins: 1, pf: 800 },
      ],
      weeks: [
        {
          week: 14,
          games: [
            [1, 4],
            [2, 3],
          ],
          teams: [
            { id: 1, mean: 100, sd: 20 },
            { id: 4, mean: 100, sd: 20 },
            { id: 2, mean: 100, sd: 0 },
            { id: 3, mean: 100, sd: 0 },
          ],
        },
      ],
      medianEnabled: false,
      playoffTeams: 2,
      sims: 500,
    });
    const two = out.find((p) => p.teamId === 2)!;
    expect(two.tree.children).toHaveLength(0);
    expect(two.tree.inChance).toBe(1);
    const three = out.find((p) => p.teamId === 3)!;
    expect(three.tree.inChance).toBe(0);
    expect(three.eliminated || three.probability === 0).toBe(true);
  });

  it("puts tiebreaks on uncertain leaves", () => {
    for (const p of playoffPaths(sixTeams)) {
      walk(p.tree, (n) => {
        for (const t of n.tiebreaks) {
          expect(n.children).toHaveLength(0);
          expect(t.share).toBeGreaterThan(0);
          expect(t.share).toBeLessThanOrEqual(1);
          const me = sixTeams.teams.find((x) => x.id === p.teamId)!;
          const rival = sixTeams.teams.find((x) => x.id === t.rival)!;
          expect(t.pfGap).toBeCloseTo(me.pf - rival.pf, 10);
        }
      });
    }
  });
});

describe("playoffPaths byWins", () => {
  it("splits every season by the team's own wins, and the breakdown adds up to the team's chance", () => {
    for (const p of playoffPaths(sixTeams)) {
      expect(p.remaining).toBe(4); // two games and two medians
      expect(p.byWins.reduce((s, b) => s + b.chance, 0)).toBeCloseTo(1, 10);
      const made = p.byWins.reduce((s, b) => s + b.chance * b.inChance, 0);
      expect(made).toBeCloseTo(p.tree.inChance, 10);
      for (const b of p.byWins) expect(b.wins).toBeLessThanOrEqual(p.remaining);
      for (let i = 1; i < p.byWins.length; i++)
        expect(p.byWins[i - 1]!.wins).toBeGreaterThan(p.byWins[i]!.wins);
    }
  });
});
