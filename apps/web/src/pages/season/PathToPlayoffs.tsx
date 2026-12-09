import {
  Badge,
  Button,
  Card,
  Grid,
  Group,
  NativeSelect,
  Progress,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import { CaretDown, CaretRight } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { playoffPathsQuery } from "../../api/queries";
import type { PathCondition, PathNode, PlayoffPaths, Season } from "../../api/schemas";
import { EmptyState, QueryError } from "../../components/QueryState";
import { TeamAvatar } from "../../components/TeamAvatar";
import { fmtDecimal, fmtPlayoffOdds, ordinal } from "../../lib/format";
import classes from "./PathToPlayoffs.module.css";
import { SeasonShell } from "./SeasonShell";

/**
 * Path to Playoffs (doc "Path to Playoffs"): the race at a glance, then for one team what it controls (its own wins),
 * its most likely ways in and out, and the full week-by-week tree of the results that decide it.
 */

type TeamPath = PlayoffPaths["paths"][number];
type Namer = (teamSeasonId: number) => string;

/** Sibling branches shown before "show more". */
const SIBLINGS = 4;
/** Scenarios in each of "ways in" / "ways out". */
const SCENARIOS = 3;

/** A chance of something happening: one decimal below 10%, whole percent above. */
function fmtChance(x: number): string {
  if (x <= 0) return "0%";
  if (x < 0.001) return "<0.1%";
  if (x >= 0.9995) return "100%";
  return x < 0.1 ? `${(x * 100).toFixed(1)}%` : `${Math.round(x * 100)}%`;
}

const oddsColor = (p: number) =>
  p >= 0.995 ? "green" : p >= 0.75 ? "teal" : p >= 0.5 ? "yellow" : p >= 0.25 ? "orange" : "red";

/** Playoff chance within a branch: "In" / "Out" when every simulated season of it ends the same way. */
function Outcome({ inChance }: { inChance: number }) {
  const sure = inChance >= 0.995 || inChance <= 0.005;
  return (
    <Badge
      color={oddsColor(inChance)}
      variant={sure ? "filled" : "light"}
      size="md"
      w={60}
      style={{ flex: "none" }}
    >
      {inChance >= 0.995 ? "In" : inChance <= 0.005 ? "Out" : `${Math.round(inChance * 100)}%`}
    </Badge>
  );
}

function namer(data: PlayoffPaths): Namer {
  return (teamSeasonId) => {
    const t = data.entities.teamSeasons[String(teamSeasonId)];
    if (!t) return `#${teamSeasonId}`;
    const manager = t.managerId !== null ? data.entities.managers[String(t.managerId)]?.name : null;
    return manager ?? t.name;
  };
}

/** One result, as a chip: the team's own results are colored, everyone else's are neutral. */
function Condition({
  c,
  self,
  name,
  size = "lg",
}: {
  c: PathCondition;
  self: number;
  name: Namer;
  size?: "md" | "lg";
}) {
  let label: string;
  let color = "gray";
  let variant: "light" | "outline" = "light";
  if (c.kind === "game") {
    if (c.winner === self) {
      label = `Beat ${name(c.loser)}`;
      color = "green";
    } else if (c.loser === self) {
      label = `Lose to ${name(c.winner)}`;
      color = "red";
    } else label = `${name(c.winner)} beats ${name(c.loser)}`;
  } else {
    variant = "outline";
    if (c.team === self) {
      label = c.beat ? "Beat the median" : "Lose to the median";
      color = c.beat ? "green" : "red";
    } else label = `${name(c.team)} ${c.beat ? "beats" : "loses to"} the median`;
  }
  return (
    <Badge color={color} variant={variant} size={size} radius="sm" tt="none" fw={500}>
      {label}
    </Badge>
  );
}

function Conditions({
  node,
  self,
  name,
  size,
}: {
  node: PathNode;
  self: number;
  name: Namer;
  size?: "md" | "lg";
}) {
  return (
    <Group gap={4}>
      {node.conditions.map((c, i) => (
        <Condition key={i} c={c} self={self} name={name} size={size} />
      ))}
    </Group>
  );
}

function ChanceBar({ chance }: { chance: number }) {
  return (
    <Tooltip label={`${fmtChance(chance)} of all simulated seasons go this way`}>
      <Group gap={6} wrap="nowrap" w={100} justify="flex-end" style={{ flex: "none" }}>
        <Text size="xs" c="dimmed" className={classes.numeric}>
          {fmtChance(chance)}
        </Text>
        <Progress value={Math.max(chance * 100, 2)} w={44} size="sm" color="gray" />
      </Group>
    </Tooltip>
  );
}

/** "Reese L. +57.4 today": who leads on points for right now. */
function pfLead(gap: number, me: string, rival: string): string {
  if (Math.abs(gap) < 0.005) return "level on PF today";
  return `${gap > 0 ? me : rival} +${fmtDecimal(Math.abs(gap))} today`;
}

/**
 * The rivals a team is most likely to end level with on record at the cut line, over all its branches: roughly how
 * often each tie happens and how often the team wins it on points for.
 */
function Tiebreakers({ path, name }: { path: TeamPath; name: Namer }) {
  const by = new Map<number, { chance: number; won: number; gap: number }>();
  for (const steps of leaves(path.tree)) {
    const leaf = steps.at(-1)!;
    for (const t of leaf.tiebreaks) {
      const c = by.get(t.rival) ?? { chance: 0, won: 0, gap: t.pfGap };
      c.chance += leaf.chance * t.share;
      c.won += leaf.chance * t.share * t.wonShare;
      by.set(t.rival, c);
    }
  }
  const rows = [...by.entries()]
    .filter(([, c]) => c.chance >= 0.005)
    .sort((a, b) => b[1].chance - a[1].chance);
  if (rows.length === 0) return null;
  return (
    <Stack gap={4}>
      <Title order={4}>Points-for tiebreakers</Title>
      <Text size="sm" c="dimmed">
        Seasons that end level on record at the cut line, decided on points for.
      </Text>
      <Table withRowBorders={false} verticalSpacing={4} className={classes.numeric} maw={560}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Tied with</Table.Th>
            <Table.Th ta="right">How often</Table.Th>
            <Table.Th>PF today</Table.Th>
            <Table.Th ta="right">Wins it</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map(([rival, c]) => (
            <Table.Tr key={rival}>
              <Table.Td>{name(rival)}</Table.Td>
              <Table.Td ta="right">~{fmtChance(c.chance)}</Table.Td>
              <Table.Td>
                <Text span size="sm" c={c.gap > 0 ? "green" : c.gap < 0 ? "red" : undefined}>
                  {pfLead(c.gap, name(path.teamId), name(rival))}
                </Text>
              </Table.Td>
              <Table.Td ta="right">{Math.round((c.won / c.chance) * 100)}%</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}

function Tiebreak({ node, self, name }: { node: PathNode; self: number; name: Namer }) {
  const [top, ...rest] = node.tiebreaks;
  if (!top) return null;
  const line = (
    <Text size="xs" c="dimmed">
      PF tiebreak vs {name(top.rival)} in {Math.round(top.share * 100)}% of these (
      {pfLead(top.pfGap, name(self), name(top.rival))})
      {rest.length > 0 && ` · +${rest.length} more`}
    </Text>
  );
  if (rest.length === 0) return line;
  return (
    <Tooltip
      multiline
      w={340}
      label={node.tiebreaks
        .map(
          (t) =>
            `${name(t.rival)}: tied in ${Math.round(t.share * 100)}%, won ${Math.round(
              t.wonShare * 100
            )}% of those, PF ${t.pfGap >= 0 ? "+" : ""}${fmtDecimal(t.pfGap)}`
        )
        .join(" · ")}
    >
      {line}
    </Tooltip>
  );
}

interface TreeProps {
  self: number;
  name: Namer;
  openAll: boolean;
}

function Branch({ node, self, name, openAll }: TreeProps & { node: PathNode }) {
  const [open, setOpen] = useState(openAll);
  const hasChildren = node.children.length > 0;
  return (
    <div>
      <div className={classes.node}>
        <div className={classes.line}>
          <div className={classes.what}>
            {hasChildren ? (
              <UnstyledButton
                className={classes.toggle}
                onClick={() => setOpen((o) => !o)}
                aria-label={open ? "Hide what comes next" : "Show what comes next"}
                aria-expanded={open}
              >
                {open ? <CaretDown size={14} /> : <CaretRight size={14} />}
              </UnstyledButton>
            ) : (
              <span className={classes.toggle} />
            )}
            <Text fw={700} size="sm" w={52} style={{ flex: "none" }} className={classes.numeric}>
              WK {node.week}
            </Text>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Conditions node={node} self={self} name={name} />
            </div>
          </div>
          <div className={classes.stats}>
            <ChanceBar chance={node.chance} />
            <Tooltip
              label={
                hasChildren
                  ? "Playoff chance from here; open it to see what decides it"
                  : "Playoff chance if this happens"
              }
            >
              <span>
                <Outcome inChance={node.inChance} />
              </span>
            </Tooltip>
          </div>
        </div>
        {!hasChildren && node.tiebreaks.length > 0 && (
          <div className={classes.under}>
            <Tiebreak node={node} self={self} name={name} />
          </div>
        )}
      </div>
      {hasChildren && open && (
        <div className={classes.children}>
          <Branches nodes={node.children} self={self} name={name} openAll={openAll} />
        </div>
      )}
    </div>
  );
}

function Branches({ nodes, self, name, openAll }: TreeProps & { nodes: PathNode[] }) {
  const [all, setAll] = useState(openAll);
  const shown = all ? nodes : nodes.slice(0, SIBLINGS);
  const hidden = nodes.slice(shown.length);
  return (
    <Stack gap={0}>
      {shown.map((n, i) => (
        <Branch key={i} node={n} self={self} name={name} openAll={openAll} />
      ))}
      {hidden.length > 0 && (
        <Button
          variant="subtle"
          size="compact-sm"
          onClick={() => setAll(true)}
          w="fit-content"
          ml={30}
        >
          {hidden.length} less likely {hidden.length === 1 ? "branch" : "branches"} (
          {fmtChance(hidden.reduce((s, n) => s + n.chance, 0))} together)
        </Button>
      )}
    </Stack>
  );
}

/** Every complete scenario, root to leaf. */
function leaves(node: PathNode, trail: PathNode[] = []): PathNode[][] {
  if (node.children.length === 0) return trail.length ? [trail] : [];
  return node.children.flatMap((c) => leaves(c, [...trail, c]));
}

function Scenario({ steps, self, name }: { steps: PathNode[]; self: number; name: Namer }) {
  const last = steps.at(-1)!;
  return (
    <div className={classes.node}>
      <Group gap={8} wrap="nowrap" align="flex-start">
        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
          {steps.map((s, i) => (
            <Group key={i} gap={6} wrap="nowrap" align="flex-start">
              <Text size="sm" fw={700} w={52} mt={1} style={{ flex: "none" }}>
                WK {s.week}
              </Text>
              <Conditions node={s} self={self} name={name} size="md" />
            </Group>
          ))}
        </Stack>
        <Stack gap={4} align="flex-end">
          <Outcome inChance={last.inChance} />
          <Text size="xs" c="dimmed" className={classes.numeric}>
            {fmtChance(last.chance)} likely
          </Text>
        </Stack>
      </Group>
      {last.tiebreaks.length > 0 && <Tiebreak node={last} self={self} name={name} />}
    </div>
  );
}

function WhatTheyControl({ path }: { path: TeamPath }) {
  const rows = path.byWins.filter((b) => b.chance >= 0.001);
  return (
    <Table withRowBorders={false} verticalSpacing={4} className={classes.numeric} maw={460}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Results won</Table.Th>
          <Table.Th ta="right">Chance</Table.Th>
          <Table.Th>Playoff chance</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((b) => (
          <Table.Tr key={b.wins}>
            <Table.Td>
              {b.wins} of {path.remaining}
              {(b.wins === path.remaining || b.wins === 0) && (
                <Text span c="dimmed" size="sm">
                  {b.wins === 0 ? " (lose out)" : " (win out)"}
                </Text>
              )}
            </Table.Td>
            <Table.Td ta="right">
              <Text span size="sm" c="dimmed">
                {fmtChance(b.chance)}
              </Text>
            </Table.Td>
            <Table.Td>
              <Group gap={8} wrap="nowrap">
                <Progress value={b.inChance * 100} color={oddsColor(b.inChance)} w={96} size="md" />
                <Text span size="sm" fw={600}>
                  {b.inChance >= 0.995
                    ? "In"
                    : b.inChance <= 0.005
                      ? "Out"
                      : `${Math.round(b.inChance * 100)}%`}
                </Text>
              </Group>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function TeamDetail({ path, data, name }: { path: TeamPath; data: PlayoffPaths; name: Namer }) {
  const [openAll, setOpenAll] = useState(false);
  const [treeKey, setTreeKey] = useState(0);
  const record = data.teams.find((r) => r.team_season_id === path.teamId);
  const all = leaves(path.tree);
  const ways = (score: (n: PathNode) => number) =>
    all
      .filter((s) => score(s.at(-1)!) > 0.0005)
      .sort((a, b) => score(b.at(-1)!) - score(a.at(-1)!))
      .slice(0, SCENARIOS);
  const waysIn = ways((n) => n.chance * n.inChance);
  const waysOut = ways((n) => n.chance * (1 - n.inChance));
  const medians = data.medianEnabled ? data.remainingWeeks.length : 0;
  const games = path.remaining - medians;
  const settled = path.clinched || path.eliminated || path.tree.children.length === 0;

  return (
    <Card withBorder padding="md">
      <Stack gap="lg">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Group gap="sm" wrap="nowrap">
            <TeamAvatar src={record?.avatar} name={name(path.teamId)} size={44} />
            <div>
              <Title order={2}>{name(path.teamId)}</Title>
              <Text c="dimmed" size="sm">
                {data.entities.teamSeasons[String(path.teamId)]?.name}
                {record &&
                  ` · ${record.wins}-${record.losses}${record.ties ? `-${record.ties}` : ""} · ${fmtDecimal(
                    record.pf
                  )} PF · ${ordinal(record.rank)}`}
              </Text>
            </div>
          </Group>
          <Stack gap={0} align="flex-end">
            <Text fz={32} fw={700} lh={1} c={oddsColor(path.probability)}>
              {fmtPlayoffOdds(path)}
            </Text>
            <Text size="xs" c="dimmed">
              {path.clinched ? "clinched" : path.eliminated ? "eliminated" : "to make the playoffs"}
            </Text>
          </Stack>
        </Group>

        {settled ? (
          <Text c="dimmed">
            {path.clinched
              ? "Clinched: in whatever happens."
              : path.eliminated
                ? "Eliminated: out whatever happens."
                : path.tree.inChance >= 0.5
                  ? "In in every simulated season: in practice nothing left on the schedule changes that."
                  : "Out in every simulated season: in practice nothing left on the schedule changes that."}
          </Text>
        ) : (
          <>
            <Stack gap={4}>
              <Title order={4}>What they control</Title>
              <Text size="sm" c="dimmed">
                {path.remaining} results left: {games} {games === 1 ? "game" : "games"}
                {medians > 0 && ` and ${medians} against the median`}. Playoff chance by how many
                they win, whatever everyone else does.
              </Text>
              <WhatTheyControl path={path} />
            </Stack>

            <Tiebreakers path={path} name={name} />

            <Grid gap="lg">
              {[
                { title: "Most likely ways in", list: waysIn },
                { title: "Most likely ways out", list: waysOut },
              ].map(({ title, list }) => (
                <Grid.Col key={title} span={12}>
                  <Stack gap={4}>
                    <Title order={4}>{title}</Title>
                    {list.length === 0 ? (
                      <Text c="dimmed" size="sm">
                        None in the simulation.
                      </Text>
                    ) : (
                      list.map((s, i) => (
                        <Scenario key={i} steps={s} self={path.teamId} name={name} />
                      ))
                    )}
                  </Stack>
                </Grid.Col>
              ))}
            </Grid>

            <Stack gap={4}>
              <Group justify="space-between">
                <Title order={4}>Every path, week by week</Title>
                <Button
                  variant="subtle"
                  size="compact-sm"
                  onClick={() => {
                    setOpenAll((o) => !o);
                    setTreeKey((k) => k + 1);
                  }}
                >
                  {openAll ? "Collapse all" : "Expand all"}
                </Button>
              </Group>
              <Text size="sm" c="dimmed">
                A line is everything that happens that week, with how likely it is (bar) and the
                playoff chance if it does. Open a line to see what the following weeks need; lines
                under one another are the alternatives.
              </Text>
              <Branches
                key={treeKey}
                nodes={path.tree.children}
                self={path.teamId}
                name={name}
                openAll={openAll}
              />
            </Stack>
          </>
        )}
      </Stack>
    </Card>
  );
}

function Race({
  data,
  name,
  selected,
  onSelect,
}: {
  data: PlayoffPaths;
  name: Namer;
  selected: number | null;
  onSelect: (teamId: number) => void;
}) {
  const byId = new Map(data.paths.map((p) => [p.teamId, p]));
  // Before week 1 there are no standings: order by chance.
  const order =
    data.teams.length > 0
      ? data.teams.map((r) => r.team_season_id)
      : [...data.paths].sort((a, b) => b.probability - a.probability).map((p) => p.teamId);
  const record = new Map(data.teams.map((r) => [r.team_season_id, r]));
  return (
    <Table verticalSpacing={6} className={classes.numeric}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th w={28}>#</Table.Th>
          <Table.Th>Team</Table.Th>
          <Table.Th ta="right">W-L</Table.Th>
          <Table.Th>Playoffs</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {order.map((id, i) => {
          const p = byId.get(id);
          const r = record.get(id);
          if (!p) return null;
          return (
            <Table.Tr
              key={id}
              className={classes.raceRow}
              data-selected={selected === id ? "" : undefined}
              data-cutoff={i + 1 === data.playoffTeams ? "" : undefined}
              onClick={() => onSelect(id)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelect(id);
                }
              }}
              aria-selected={selected === id}
            >
              <Table.Td>{r?.rank ?? i + 1}</Table.Td>
              <Table.Td>
                <Group gap={6} wrap="nowrap">
                  <TeamAvatar src={r?.avatar} name={name(id)} size={20} />
                  <Text size="sm" fw={selected === id ? 700 : 500} truncate>
                    {name(id)}
                  </Text>
                </Group>
              </Table.Td>
              <Table.Td ta="right">
                <Text size="sm">
                  {r ? `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}` : "–"}
                </Text>
              </Table.Td>
              <Table.Td>
                <Group gap={6} wrap="nowrap">
                  <Progress
                    value={p.probability * 100}
                    color={oddsColor(p.probability)}
                    w={44}
                    size="sm"
                  />
                  <Text size="sm" w={40} ta="right" fw={p.clinched ? 700 : undefined}>
                    {p.clinched ? "✓" : p.eliminated ? "✗" : fmtPlayoffOdds(p)}
                  </Text>
                </Group>
              </Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}

function Body({ season }: { season: Season }) {
  const [params, setParams] = useSearchParams();
  const weekParam = params.get("week");
  const q = useQuery(
    playoffPathsQuery(season.id, weekParam === null ? undefined : Number(weekParam))
  );
  if (q.isError) return <QueryError error={q.error} />;
  if (!q.data)
    return (
      <Stack gap="xs">
        <Text c="dimmed" size="sm">
          Simulating the rest of the season…
        </Text>
        <Skeleton h={480} />
      </Stack>
    );
  const data = q.data;
  const name = namer(data);
  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null || value === "") next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  // The live week, when the regular season is still on; anything earlier is a replay.
  const now =
    season.status !== "complete" && (season.lastCompletedWeek ?? 0) < season.regularSeasonWeeks
      ? (season.lastCompletedWeek ?? 0)
      : null;

  // Default team: the closest race (nearest to a coin flip).
  const teamParam = Number(params.get("team"));
  const selected =
    data.paths.find((p) => p.teamId === teamParam) ??
    [...data.paths].sort(
      (a, b) => Math.abs(a.probability - 0.5) - Math.abs(b.probability - 0.5)
    )[0];

  return (
    <Stack gap="md">
      <Group align="flex-end" gap="md">
        <NativeSelect
          label="As of"
          value={String(data.asOf)}
          data={data.weeks.map((w) => ({
            value: String(w),
            label: (w === 0 ? "Before week 1" : `After week ${w}`) + (w === now ? " (now)" : ""),
          }))}
          onChange={(e) => set("week", e.currentTarget.value)}
        />
        {data.asOf !== now && data.paths.length > 0 && (
          <Badge variant="light" color="grape" size="lg" mb={6} tt="none">
            Replay: as if only weeks 1-{data.asOf} had been played
          </Badge>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {data.playoffTeams} teams make the playoffs. Weeks left: {data.remainingWeeks.join(", ")}
        {data.medianEnabled && ", each with a game against the median"}. From 20,000 simulations of
        the rest of the season with projected scores; ties on record go to points for. Pick a team
        to see what it needs.
      </Text>
      {data.paths.length === 0 ? (
        <EmptyState>No regular-season weeks left to simulate.</EmptyState>
      ) : (
        <Grid gap="md">
          <Grid.Col span={{ base: 12, lg: 4 }}>
            <Card withBorder padding="xs">
              <Race
                data={data}
                name={name}
                selected={selected?.teamId ?? null}
                onSelect={(id) => set("team", String(id))}
              />
            </Card>
          </Grid.Col>
          <Grid.Col span={{ base: 12, lg: 8 }}>
            {selected && (
              <TeamDetail
                key={`${selected.teamId}:${data.asOf}`}
                path={selected}
                data={data}
                name={name}
              />
            )}
          </Grid.Col>
        </Grid>
      )}
    </Stack>
  );
}

export default function PathToPlayoffs() {
  return <SeasonShell title="Path to Playoffs">{(season) => <Body season={season} />}</SeasonShell>;
}
