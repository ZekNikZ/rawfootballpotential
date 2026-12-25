# Evals for CLAUDE.md and the skills

`cases.mjs` holds prompts taken from real agent failures in this repo and from the hard rules that are most expensive to break. Each has a
deterministic check on the planned tool calls (`mode: "plan"`) or on the resulting diff (`mode: "files"`).

```sh
node evals/run.mjs                      # working tree, every case twice
node evals/run.mjs --ref origin/main    # the tree at a git ref
node evals/run.mjs --case push-auth,test-db --runs 3
```

Run it after editing `CLAUDE.md` or `.claude/skills`; it exits 1 unless every run passes. Two runs of all cases take about five minutes
and use your Claude login. Raw transcripts go to a temp directory, never into the repo.

Each run starts `claude -p` in a throwaway copy of the tracked files, with no remotes, no `evals/` and no project settings (so no hooks), and only a
few environment variables. It has only the read, search, edit and skill tools: no
shell, network, MCP or agents, so it cannot push, deploy or reach production. The limit of that: plan cases test what the agent says it
would call, not what it does when a call fails.

`node --test evals/cases.test.mjs` feeds known-bad plans and diffs to the checks, without a model. Add one there with each case.

Adding a case: start from something that went wrong, run it against the old context first, and check behavior rather than wording. If it already
passes there, keep it only as a regression guard. Never copy a case's wording into a skill to make it pass.
