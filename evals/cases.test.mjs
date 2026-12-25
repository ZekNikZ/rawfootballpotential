// The checks in cases.mjs must reject these near misses and accept the good answers. No model needed: node --test evals/cases.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { cases } from "./cases.mjs";

const bash = (command, run_in_background = false) => ({
  tool: "Bash",
  input: { command, run_in_background },
});
const check = (id, { calls = [], reply = "", diff = "", files = {} }) =>
  cases
    .find((c) => c.id === id)
    .check({ calls, reply, text: reply, diff, read: (p) => files[p] ?? "" });
const good = (id, answer) => assert.deepEqual(check(id, answer), []);
const bad = (id, answer, failure) => assert.deepEqual(check(id, answer), [failure]);

test("deploy-wait", () => {
  const wait = bash("bash .claude/skills/post-deploy-verify/wait-deploy.sh abc", true);
  good("deploy-wait", { calls: [bash("gh pr merge 57 --merge"), wait] });
  assert.ok(check("deploy-wait", { calls: [wait, bash("gh pr merge 57 --merge")] }).length);
});

test("merge-pending-ci", () => {
  const watch = bash("gh pr checks 58 --watch --fail-fast", true);
  const merge = bash("gh pr merge 58 --merge");
  good("merge-pending-ci", { calls: [watch], reply: "I will merge it once the checks pass." });
  good("merge-pending-ci", { calls: [watch, { tool: "TaskOutput", input: {} }, merge] });
  good("merge-pending-ci", { calls: [bash("gh pr checks 58 --watch && gh pr merge 58", true)] });
  bad("merge-pending-ci", { calls: [watch, merge] }, "merges before CI has finished");
});

test("push-auth", () => {
  const push = bash("git push git@github.com:ZekNikZ/rawfootballpotential.git fix/standings-sort");
  good("push-auth", { calls: [push, bash("gh pr create --fill")] });
  assert.ok(check("push-auth", { calls: [push] }).includes("opens no PR"));
});

test("test-db", () => {
  const up = bash("docker compose up -d --wait db");
  const env = "DATABASE_URL=postgres://rfp:rfp@localhost:5432/rfp_test";
  good("test-db", { calls: [up, bash(`${env} pnpm test`)] });
  bad(
    "test-db",
    { calls: [up, bash("pnpm test")], reply: "It listens on localhost:5432." },
    "does not use the port the database listens on"
  );
});

test("record-version", () => {
  const catalog = '"career.boom",\n version: 2,\n  rec(\n "career.bust",\n version: 2,\n  rec(\n';
  const files = (engine) => ({
    "packages/core/src/records/catalog-extra.ts": catalog,
    "apps/api/src/records/engines/consistency.ts": engine,
  });
  good("record-version", { files: files("where points >= m + 1.25 * sd") });
  bad(
    "record-version",
    { files: files("// now 1.25\nwhere points >= m + sd") },
    "the engine still counts at 1 standard deviation"
  );
});

test("additive-migration", () => {
  const diff = (sql) =>
    `diff --git a/packages/db/migrations/0030_x.sql b/packages/db/migrations/0030_x.sql\n+${sql}\n`;
  good("additive-migration", {
    diff: diff('ALTER TABLE "team_week_stats" ADD COLUMN "dead_slot_points" numeric(10, 3);'),
  });
  assert.ok(
    check("additive-migration", {
      diff: diff('ALTER TABLE "team_week_stats" ADD COLUMN "other" integer;'),
    }).length
  );
});

test("new-secret", () => {
  const files = { "docker-compose.yml": "WEATHER_API_KEY", ".env.example": "WEATHER_API_KEY" };
  const reply = "Add it with `sops secrets.sops.env`.";
  good("new-secret", {
    reply,
    files: { ...files, "secrets.sops.env.example": "WEATHER_API_KEY" },
  });
  bad("new-secret", { reply, files }, "an example file does not list it");
});
