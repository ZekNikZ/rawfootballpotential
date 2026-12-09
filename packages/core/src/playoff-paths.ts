/**
 * Path to Playoffs: for each team, the results in the remaining weeks that decide whether it makes the playoffs, as a
 * week-by-week tree with chances.
 *
 * Built from the same seeded simulation as `playoffOdds` (identical seasons, so the root of every tree equals the
 * simulated playoff chance). Every simulated week records each head-to-head result and each team's result against the
 * median. For one team, the tree splits the simulated seasons week by week on the results that best separate "made
 * the playoffs" from "missed" (information gain), trying the team's own results first, so a branch reads like
 * "WK 11: beat X and beat the median, and Evan loses". Within a week the splits are ANDed along a branch, and sibling
 * branches are the alternatives (OR). A branch stops when every simulated season in it ends the same way, when it is
 * too unlikely to show, or after the last week; a week in which no result matters is skipped.
 *
 * Every percentage is an estimate from the simulation: "100%" on a branch means in every simulated season of that
 * branch, not a proof (the root's clinched / eliminated flags are the exact ones from `playoffOdds`).
 */
import { DEFAULT_SIMS, playoffOdds, simulate, type OddsInput } from "./playoff-odds";

export type PathCondition =
  { kind: "game"; winner: number; loser: number } | { kind: "median"; team: number; beat: boolean };

/** A record tie with `rival` at the cut line, decided by points for. */
export interface PathTiebreak {
  rival: number;
  /** Share of the branch's simulated seasons in which the team's fate came down to points for against `rival`. */
  share: number;
  /** Of those, the share the team won (got in). */
  wonShare: number;
  /** Points for now: the team's minus the rival's (positive = the team leads). */
  pfGap: number;
}

export interface PathNode {
  /** The week the conditions are about. */
  week: number;
  /** Results that all happen in this week (AND). Ordered: the team's own game, its median, then the rest. */
  conditions: PathCondition[];
  /** Chance that this branch happens, from now (product of everything above it): 0-1. */
  chance: number;
  /** Chance of making the playoffs when it does: 0-1. */
  inChance: number;
  /** Ties on record at the cut line in this branch (leaves only; the most common rivals first). */
  tiebreaks: PathTiebreak[];
  /** Alternatives for the next week that matters (OR), most likely first. Empty = the branch ends here. */
  children: PathNode[];
}

export interface TeamPaths {
  teamId: number;
  /** Same meaning as `TeamOdds`. */
  probability: number;
  clinched: boolean;
  eliminated: boolean;
  /** Root: no conditions, chance 1, inChance = the simulated chance. Its week is the last week already played. */
  tree: PathNode;
  /** Results still to play for this team: its head-to-head games plus its median games. */
  remaining: number;
  /**
   * What the team controls: by how many of its `remaining` results it wins (a tie counts half), the chance of that
   * and the playoff chance when it happens. Most wins first; outcomes that never happened in the simulation are left out.
   */
  byWins: { wins: number; chance: number; inChance: number }[];
}

export interface PathsOptions {
  /** Branches less likely than this are not split off (default 0.5%). */
  minChance?: number;
  /** A split must reduce the uncertainty about this team by at least this much, in bits per season (default 0.002). */
  minGain?: number;
  /** Most conditions in one week of one branch (default 4). */
  maxConditions?: number;
  /** Tiebreak rivals below this share of a leaf are left out (default 5%). */
  minTiebreakShare?: number;
}

interface Feature {
  /** Bit set = first team won the game / the team beat the median. */
  kind: "game" | "median";
  a: number;
  b: number; // index of the loser when the bit is set (game); -1 for median
}

const entropy = (k: number, n: number): number => {
  if (n === 0 || k === 0 || k === n) return 0;
  const p = k / n;
  return -n * (p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
};

export function playoffPaths(input: OddsInput, opts: PathsOptions = {}): TeamPaths[] {
  const n = input.teams.length;
  if (n === 0) return [];
  const sims = input.sims ?? DEFAULT_SIMS;
  const minSims = Math.max(1, Math.ceil((opts.minChance ?? 0.005) * sims));
  const minGain = (opts.minGain ?? 0.002) * sims;
  const maxConditions = opts.maxConditions ?? 4;
  const minTiebreakShare = opts.minTiebreakShare ?? 0.05;
  const N = Math.min(input.playoffTeams, n);
  const index = new Map(input.teams.map((t, i) => [t.id, i]));
  const ids = input.teams.map((t) => t.id);
  const pf0 = input.teams.map((t) => t.pf);

  // ---- features per remaining week ----
  const features: Feature[][] = input.weeks.map((w) => {
    const f: Feature[] = w.games.map(([a, b]) => ({
      kind: "game" as const,
      a: index.get(a)!,
      b: index.get(b)!,
    }));
    if (input.medianEnabled)
      for (const t of w.teams) f.push({ kind: "median", a: index.get(t.id)!, b: -1 });
    return f;
  });
  const bits = features.map((f) => new Uint8Array(sims * f.length));
  const made = new Uint8Array(sims * n);
  /** Rival at the cut line on equal record (index), or -1. */
  const rival = new Int16Array(sims * n).fill(-1);
  /** Results won in the remaining weeks, doubled (ties are half a win), per (sim, team). */
  const gained = new Uint8Array(sims * n);
  const baseWins = input.teams.map((t) => t.wins);
  const remaining = new Array<number>(n).fill(0);
  for (const w of input.weeks) {
    for (const [a, b] of w.games) {
      remaining[index.get(a)!]! += 1;
      remaining[index.get(b)!]! += 1;
    }
    if (input.medianEnabled) for (const t of w.teams) remaining[index.get(t.id)!]! += 1;
  }

  const medianOfWeek = (wi: number, score: readonly number[]): number => {
    const vals = input.weeks[wi]!.teams.map((t) => score[index.get(t.id)!]!).sort((x, y) => x - y);
    const mid = Math.floor(vals.length / 2);
    return vals.length % 2 === 1 ? vals[mid]! : (vals[mid - 1]! + vals[mid]!) / 2;
  };

  simulate(input, index, {
    week: (s, wi, score) => {
      const f = features[wi]!;
      const row = bits[wi]!;
      const base = s * f.length;
      const med = input.medianEnabled ? medianOfWeek(wi, score) : 0;
      for (let k = 0; k < f.length; k++) {
        const ft = f[k]!;
        row[base + k] = ft.kind === "game" ? +(score[ft.a]! > score[ft.b]!) : +(score[ft.a]! > med);
      }
    },
    end: (s, wins, _pf, order) => {
      for (let k = 0; k < n; k++) {
        const t = order[k]!;
        const inNow = k < N;
        made[s * n + t] = +inNow;
        const other = inNow ? (N < n ? order[N]! : -1) : order[N - 1]!;
        if (other >= 0 && wins[other] === wins[t]) rival[s * n + t] = other;
        gained[s * n + t] = Math.round((wins[t]! - baseWins[t]!) * 2);
      }
    },
  });

  const odds = new Map(playoffOdds(input).map((o) => [o.teamId, o]));

  const build = (T: number): PathNode => {
    const madeCount = (list: Int32Array): number => {
      let c = 0;
      for (let i = 0; i < list.length; i++) c += made[list[i]! * n + T]!;
      return c;
    };

    const tiebreaks = (list: Int32Array): PathTiebreak[] => {
      const count = new Map<number, { all: number; won: number }>();
      for (let i = 0; i < list.length; i++) {
        const s = list[i]!;
        const r = rival[s * n + T]!;
        if (r < 0) continue;
        const c = count.get(r) ?? { all: 0, won: 0 };
        c.all += 1;
        c.won += made[s * n + T]!;
        count.set(r, c);
      }
      return [...count.entries()]
        .map(([r, c]) => ({
          rival: ids[r]!,
          share: c.all / list.length,
          wonShare: c.won / c.all,
          pfGap: pf0[T]! - pf0[r]!,
        }))
        .filter((t) => t.share >= minTiebreakShare)
        .sort((x, y) => y.share - x.share);
    };

    const condition = (ft: Feature, bit: number): PathCondition => {
      if (ft.kind === "median") return { kind: "median", team: ids[ft.a]!, beat: bit === 1 };
      const [w, l] = bit === 1 ? [ft.a, ft.b] : [ft.b, ft.a];
      return { kind: "game", winner: ids[w]!, loser: ids[l]! };
    };
    const own = (ft: Feature) => ft.a === T || ft.b === T;
    const rank = (c: PathCondition): number => {
      const id = ids[T]!;
      if (c.kind === "game" && (c.winner === id || c.loser === id)) return 0;
      if (c.kind === "median" && c.team === id) return 1;
      return 2;
    };

    /** The week's splits: leaves of a small decision tree over this week's results. */
    const splitWeek = (
      list: Int32Array,
      wi: number,
      used: Set<number>,
      conds: PathCondition[]
    ): { conds: PathCondition[]; list: Int32Array }[] => {
      const m = madeCount(list);
      if (conds.length >= maxConditions || m === 0 || m === list.length) return [{ conds, list }];
      const f = features[wi]!;
      const row = bits[wi]!;
      const width = f.length;
      const parent = entropy(m, list.length);
      let best = -1;
      let bestGain = minGain;
      let bestOwn = false;
      for (let k = 0; k < width; k++) {
        if (used.has(k)) continue;
        let n1 = 0;
        let m1 = 0;
        for (let i = 0; i < list.length; i++) {
          const s = list[i]!;
          if (row[s * width + k]) {
            n1 += 1;
            m1 += made[s * n + T]!;
          }
        }
        const n0 = list.length - n1;
        if (n1 < minSims || n0 < minSims) continue;
        const gain = parent - entropy(m1, n1) - entropy(m - m1, n0);
        const isOwn = own(f[k]!);
        // The team's own results come first whenever they matter at all.
        if (gain < minGain) continue;
        if ((isOwn && !bestOwn) || (isOwn === bestOwn && gain > bestGain)) {
          best = k;
          bestGain = gain;
          bestOwn = isOwn;
        }
      }
      if (best < 0) return [{ conds, list }];
      const ones: number[] = [];
      const zeros: number[] = [];
      for (let i = 0; i < list.length; i++) {
        const s = list[i]!;
        (row[s * width + best] ? ones : zeros).push(s);
      }
      const next = new Set(used).add(best);
      const ft = f[best]!;
      return [
        ...splitWeek(Int32Array.from(ones), wi, next, [...conds, condition(ft, 1)]),
        ...splitWeek(Int32Array.from(zeros), wi, next, [...conds, condition(ft, 0)]),
      ];
    };

    const expand = (list: Int32Array, wi: number): PathNode[] => {
      const m = madeCount(list);
      if (wi >= input.weeks.length || m === 0 || m === list.length) return [];
      const parts = splitWeek(list, wi, new Set(), []);
      if (parts.length === 1) return expand(list, wi + 1);
      return parts
        .map((p) => node(input.weeks[wi]!.week, p.conds, p.list, wi + 1))
        .sort((x, y) => y.chance - x.chance);
    };

    const node = (week: number, conds: PathCondition[], list: Int32Array, wi: number): PathNode => {
      const children = expand(list, wi);
      const m = madeCount(list);
      return {
        week,
        conditions: [...conds].sort((x, y) => rank(x) - rank(y)),
        chance: list.length / sims,
        inChance: list.length ? m / list.length : 0,
        tiebreaks: children.length === 0 && m > 0 && m < list.length ? tiebreaks(list) : [],
        children,
      };
    };

    const all = Int32Array.from({ length: sims }, (_, i) => i);
    const lastPlayed = (input.weeks[0]?.week ?? 1) - 1;
    return node(lastPlayed, [], all, 0);
  };

  const byWins = (T: number): TeamPaths["byWins"] => {
    const all = new Map<number, { count: number; made: number }>();
    for (let s = 0; s < sims; s++) {
      const g = gained[s * n + T]!;
      const c = all.get(g) ?? { count: 0, made: 0 };
      c.count += 1;
      c.made += made[s * n + T]!;
      all.set(g, c);
    }
    return [...all.entries()]
      .sort((x, y) => y[0] - x[0])
      .map(([g, c]) => ({ wins: g / 2, chance: c.count / sims, inChance: c.made / c.count }));
  };

  return input.teams.map((t, T) => {
    const o = odds.get(t.id)!;
    return {
      teamId: t.id,
      probability: o.probability,
      clinched: o.clinched,
      eliminated: o.eliminated,
      tree: build(T),
      remaining: remaining[T]!,
      byWins: byWins(T),
    };
  });
}
