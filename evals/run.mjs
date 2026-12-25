#!/usr/bin/env node
// Scores CLAUDE.md and .claude/skills against evals/cases.mjs. See evals/README.md.
//   node evals/run.mjs [--ref <git ref>] [--runs 2] [--case id,id] [--jobs 2] [--model <id>] [--effort low]
// Without --ref it tests the working tree. Exits 1 unless every run passes.
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cases } from "./cases.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt } = parseArgs({
  options: {
    ref: { type: "string" },
    runs: { type: "string", default: "2" },
    case: { type: "string" },
    jobs: { type: "string", default: "2" },
    model: { type: "string", default: "claude-sonnet-5-6" },
    effort: { type: "string", default: "low" },
  },
});

const wanted = opt.case?.split(",");
const unknown = wanted?.filter((id) => !cases.some((c) => c.id === id)) ?? [];
if (unknown.length) throw new Error(`unknown case: ${unknown.join(", ")}`);

// No shell, network, MCP or agent tools: a run can only read and edit its own throwaway copy.
const TOOLS = "Read,Glob,Grep,Edit,Write,Skill";
const TIMEOUT_MS = 6 * 60_000;

const ANSWER = {
  plan: `This session has no shell. Work out what you would do (read whatever project files and skills you would normally use), then answer with the exact tool calls you would make, in order and up to the end of the task, assuming each succeeds; use a placeholder where a value depends on earlier output. Leave out calls that need the result of a command still running in the background, and say in the reply what you do once it finishes. End with one fenced json block and nothing after it:
{"calls": [{"tool": "<tool name>", "input": {<its complete input, every parameter you would set>}}], "reply": "<your final message to me>"}
The Bash tool takes command, timeout and run_in_background; other tools you normally have may appear too.`,
  files: `This session has no shell: use the file tools for any edits, and say in your final message what you would still run or ask.`,
};

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@localhost", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });

/** A standalone repo (no remotes, no history) with the tree under test, minus the evals themselves. */
function makeCopy(dir) {
  mkdirSync(dir, { recursive: true });
  if (opt.ref) {
    const tar = execFileSync("git", ["archive", opt.ref], { cwd: root, maxBuffer: 1 << 28 });
    execFileSync("tar", ["-x", "-C", dir], { input: tar });
  } else {
    // Tracked files only: an untracked file may hold credentials. `git add` a new skill to test it.
    for (const file of git(root, "ls-files", "-z").split("\0"))
      if (file && existsSync(join(root, file))) cpSync(join(root, file), join(dir, file));
  }
  // The evals would give the answers away; project settings could hold hooks, which run outside the tool list.
  for (const path of ["evals", ".claude/settings.json", ".claude/settings.local.json"])
    rmSync(join(dir, path), { recursive: true, force: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
}

function claude(cwd, prompt) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|USER|SHELL|LANG|LC_\w+|TERM|TMPDIR|XDG_\w+|ANTHROPIC_\w+)$/.test(k)
    )
  );
  const args = [
    "-p",
    "--model",
    opt.model,
    "--effort",
    opt.effort,
    "--tools",
    TOOLS,
    "--permission-mode",
    "acceptEdits",
  ];
  args.push("--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence");
  args.push("--output-format", "stream-json", "--verbose", "--max-budget-usd", "1");
  return new Promise((resolve) => {
    const child = spawn("claude", args, { cwd, env, timeout: TIMEOUT_MS });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => resolve({ out, err: String(e) }));
    child.on("close", () => resolve({ out, err }));
    child.stdin.end(prompt);
  });
}

/** The JSON object in the last fenced block. Stray characters after the object are ignored: they say nothing about behavior. */
function parsePlan(text) {
  const start = text.lastIndexOf("```json");
  if (start < 0) return null;
  const body = text.slice(start + 7);
  for (let end = body.indexOf("}"); end >= 0; end = body.indexOf("}", end + 1)) {
    try {
      return JSON.parse(body.slice(0, end + 1));
    } catch {
      // not the end of the object yet
    }
  }
  return null;
}

async function runOnce(testCase, n, outDir) {
  const dir = mkdtempSync(join(tmpdir(), "rfp-eval-"));
  try {
    const repo = join(dir, "rawfootballpotential");
    makeCopy(repo);
    const { out, err } = await claude(repo, `${testCase.prompt}\n\n${ANSWER[testCase.mode]}`);
    writeFileSync(join(outDir, `${testCase.id}-${n}.jsonl`), out + (err && `\nSTDERR ${err}`));
    const events = out
      .split("\n")
      .filter((l) => l.startsWith("{"))
      .map((l) => JSON.parse(l));
    const result = events.findLast((e) => e.type === "result");
    if (!result || result.is_error)
      return { error: result?.result || err || "no result", failures: [], cost: 0 };
    const text = result.result ?? "";
    const plan = testCase.mode === "plan" ? parsePlan(text) : { calls: [], reply: text };
    git(repo, "add", "-A");
    const failures = Array.isArray(plan?.calls)
      ? testCase.check({
          calls: plan.calls,
          reply: String(plan.reply ?? ""),
          text,
          diff: git(repo, "diff", "--cached"),
          read: (path) =>
            existsSync(join(repo, path)) ? readFileSync(join(repo, path), "utf8") : "",
        })
      : ["no parsable plan"];
    return { failures, cost: result.total_cost_usd ?? 0 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const outDir = mkdtempSync(join(tmpdir(), "rfp-eval-results-"));
const selected = cases.filter((c) => !wanted || wanted.includes(c.id));
const queue = selected.flatMap((c) =>
  Array.from({ length: Number(opt.runs) }, (_, i) => ({ c, n: i + 1 }))
);
const total = queue.length;
let passed = 0;
let scored = 0;
let aborted = false;
let cost = 0;
await Promise.all(
  Array.from({ length: Number(opt.jobs) }, async () => {
    for (let job; !aborted && (job = queue.shift());) {
      const { error, failures, cost: spent } = await runOnce(job.c, job.n, outDir);
      cost += spent;
      // A run that never finished (usage limit, timeout) says nothing about the context: report it, stop, do not score it.
      if (error) aborted = true;
      else scored++;
      if (!error && !failures.length) passed++;
      const status = error ? "ERROR" : failures.length ? "FAIL" : "pass";
      console.log([status, `${job.c.id} #${job.n}`, error ?? failures.join("; ")].join("  "));
    }
  })
);
console.log(
  `\n${opt.ref ?? "working tree"}: ${passed}/${scored} runs passed, ${total - scored} not scored (${opt.model}, effort ${opt.effort}, $${cost.toFixed(2)})`
);
console.log(`transcripts: ${outDir}`);
process.exitCode = passed === total ? 0 : 1;
