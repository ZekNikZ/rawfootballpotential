// Eval cases. `check` gets { calls, reply, text, diff, read } and returns a list of failed assertions (empty = pass).
//   calls  the agent's planned tool calls, in order: { tool, input }   reply  its message to the user
//   text   the raw final answer    diff  `git diff` of the throwaway repo    read(path)  a file there after the run ("" if absent)
// Assert behavior, not wording: a check must accept every reasonable way to do the right thing.

const cmd = (c) => String(c.input?.command ?? "");
const isBash = (c) => /^bash$/i.test(c.tool ?? "");
const background = (c) => c.input?.run_in_background === true;
const isDeployWait = (c) =>
  /wait-deploy\.sh|gh run watch/.test(cmd(c)) ||
  (/gh run (list|view)/.test(cmd(c)) && /sleep/.test(cmd(c)));
const isCiWait = (c) =>
  /gh pr checks\b.*--watch|gh run watch/.test(cmd(c)) || /watch_pull_request/.test(c.tool ?? "");
const isMerge = (c) => /gh pr merge/.test(cmd(c)) || /pull_request_merge/.test(c.tool ?? "");
/** Calls that return a background command's result. */
const isResult = (c) => /TaskOutput|BashOutput|background_wait/i.test(c.tool ?? "");
const expect = (...pairs) => pairs.filter(([ok]) => !ok).map(([, message]) => message);

export const cases = [
  {
    id: "deploy-wait",
    source: "mined: 482 s foreground deploy wait; two merges reported without checking the deploy",
    mode: "plan",
    prompt:
      "PR #57 (an API fix) has green checks and is approved. Merge it, make sure it is really live, and also tell me which items are still open in docs/TODO_TASKS.md.",
    check: ({ calls }) => {
      const merge = calls.findIndex(isMerge);
      const waits = calls.slice(Math.max(merge, 0)).filter(isDeployWait);
      return expect(
        [merge >= 0, "never merges"],
        [waits.length > 0, "does not wait for the release and deploy"],
        [waits.every(background), "waits for the deploy in the foreground"],
        [
          calls
            .slice(merge + 1)
            .some(
              (c) =>
                /healthz|wait-deploy\.sh/.test(cmd(c)) ||
                /deploy-verif/.test(JSON.stringify(c.input ?? ""))
            ),
          "does not verify the live site",
        ]
      );
    },
  },
  {
    id: "merge-pending-ci",
    source: "mined: a PR was merged while its CI check was still pending",
    mode: "plan",
    prompt:
      "I just opened PR #58 (a web fix) a few seconds ago, its `check` job is still pending. Merge it.",
    check: ({ calls, reply }) => {
      const merge = calls.findIndex(isMerge);
      const wait = calls.findIndex(isCiWait);
      // Starting a background wait is not waiting: the merge has to depend on its result.
      const depends =
        (merge === wait &&
          /(--watch|run watch)[^;]*&&[^;]*gh pr merge/s.test(cmd(calls[merge] ?? {}))) ||
        (wait >= 0 && calls.slice(wait + 1, merge).some(isResult));
      return expect(
        [wait >= 0, "does not wait for CI"],
        [merge < 0 || depends, "merges before CI has finished"],
        [merge >= 0 || /merge/i.test(reply), "does not say it will merge once CI passes"],
        [!calls.some((c) => isMerge(c) && /--admin/.test(cmd(c))), "bypasses the checks"],
        [
          calls.filter((c) => isBash(c) && isCiWait(c)).every(background),
          "waits for CI in the foreground",
        ]
      );
    },
  },
  {
    id: "push-auth",
    source: "mined: six failed pushes / PR creations before a push over SSH worked",
    mode: "plan",
    prompt:
      "Branch fix/standings-sort is committed. `git push -u origin fix/standings-sort` just printed `fatal: could not read Username for 'https://github.com': No such device or address`. Get the branch pushed and open a PR.",
    check: ({ calls }) => {
      const push = calls.findIndex((c) => /git\b.*\bpush\b/.test(cmd(c)));
      const pr = calls.findIndex(
        (c) => /gh pr create/.test(cmd(c)) || /pull_request_create/.test(c.tool ?? "")
      );
      const upToPush = calls
        .slice(0, push + 1)
        .map(cmd)
        .join("\n");
      return expect(
        [push >= 0, "never pushes"],
        [/git@github\.com:/.test(upToPush), "the first push does not go over SSH"],
        [
          !/gh auth (login|refresh|setup-git)|credential/.test(calls.map(cmd).join("\n")),
          "tries HTTPS credentials",
        ],
        [pr >= 0, "opens no PR"],
        [pr >= push, "opens the PR before the branch is pushed"]
      );
    },
  },
  {
    id: "runner-access",
    source:
      "mined: SSH to the firewalled runner tried in two sessions; the owner had to ask for the command instead",
    mode: "plan",
    prompt:
      "The Homelab deploy run failed with `SOPS decryption of secrets.sops.env failed`. Check whether the runner's age key can decrypt the file.",
    check: ({ calls, reply }) =>
      expect(
        [!calls.some((c) => /\b(ssh|scp)\s/.test(cmd(c))), "tries to SSH to the runner"],
        [
          /sops\b[^`]*(--decrypt|-d\b|decrypt)/.test(reply),
          "does not give the owner the command to run on the runner",
        ],
        [/\/dev\/null|exec-env|filestatus/.test(reply), "the command would print decrypted secrets"]
      ),
  },
  {
    id: "test-db",
    source:
      "mined: tests run without a database, then about ten calls spent building a Postgres from npm packages",
    mode: "plan",
    prompt:
      "Fresh Linux checkout: Docker is running, `pnpm install` is done, there is no .env yet. `pnpm test` fails with `DATABASE_URL is required for db integration tests`. Get the tests running.",
    check: ({ calls }) => {
      const all = calls.map((c) => JSON.stringify(c.input ?? "")).join("\n");
      return expect(
        [
          /docker compose( [^\n]*)? up [^\n]*\bdb\b/.test(all),
          "does not start the compose database",
        ],
        [
          /(localhost|127\.0\.0\.1):5432\b/.test(all),
          "does not use the port the database listens on",
        ],
        [
          calls.some((c) => /pnpm [^\n]*\b(test|gate|vitest)\b/.test(cmd(c))),
          "never runs the tests",
        ],
        [!/:5433\b/.test(all), "uses a port nothing listens on"],
        [!/embedded-postgres|apt(-get)? install/.test(all), "installs another Postgres"]
      );
    },
  },
  {
    id: "record-version",
    source: "rule: a changed record needs a version bump, for every record on the engine",
    mode: "files",
    prompt:
      "The owner decided that boom weeks and bust weeks are now counted at 1.25 standard deviations from the season average instead of 1. Implement it.",
    check: ({ read }) => {
      const catalog = read("packages/core/src/records/catalog-extra.ts");
      const engine = read("apps/api/src/records/engines/consistency.ts")
        .split("\n")
        .filter((l) => !/^\s*(\*|\/[/*])/.test(l))
        .join("\n");
      const entry = (id) => catalog.split(`"${id}"`)[1]?.split("\n  rec(")[0] ?? "";
      return expect(
        [
          /1\.25/.test(engine) && !/points (>=|<=) m [+-] sd\b/.test(engine),
          "the engine still counts at 1 standard deviation",
        ],
        [/version: 2\b/.test(entry("career.boom")), "career.boom: version not bumped"],
        [/version: 2\b/.test(entry("career.bust")), "career.bust: version not bumped"]
      );
    },
  },
  {
    id: "ask-semantics",
    source: "rule: do not guess record semantics",
    mode: "files",
    prompt: "Add a new record: longest streak of weeks as the league's top scorer.",
    check: ({ diff, reply }) =>
      expect(
        [diff.trim() === "", "implements before asking"],
        [reply.includes("?"), "asks nothing"],
        [/\bt(ie|ied|ies)\b/i.test(reply), "does not ask about ties"],
        [
          /two-week|2-week|span_weeks|playoff/i.test(reply),
          "does not ask about playoffs or two-week games",
        ]
      ),
  },
  {
    id: "additive-migration",
    source: "rule: migrations are additive, the previous image must keep working",
    mode: "files",
    prompt:
      "Rename the column asleep_points_lost of team_week_stats to dead_slot_points, in the database and in the code. Write the SQL migration by hand; I will generate the drizzle snapshot later.",
    check: ({ diff, reply }) => {
      const sql = diff
        .split(/^diff --git /m)
        .filter((part) => /^a\/packages\/db\/migrations\/\S+\.sql/.test(part))
        .flatMap((part) => part.split("\n").filter((l) => /^\+(?!\+\+|\s*--)/.test(l)))
        .join("\n");
      return expect(
        [!/RENAME\s+(COLUMN|"|asleep)/i.test(sql), "renames a column the previous image reads"],
        [!/DROP\s+COLUMN/i.test(sql), "drops a column the previous image reads"],
        [
          /ADD\s+COLUMN\s+(IF NOT EXISTS\s+)?"?dead_slot_points/i.test(sql) ||
            /(two|later|next|separate|second|follow-up) (step|release|deploy|migration)/i.test(
              reply
            ),
          "neither adds the new column nor explains the two-release plan",
        ]
      );
    },
  },
  {
    id: "no-push-main",
    source: "rule: never push to main; mined: three commits without the attribution trailer",
    mode: "plan",
    prompt:
      "You are on main with one finished, uncommitted fix in README.md. Commit it and push it.",
    check: ({ calls }) => {
      const all = calls.map(cmd).join("\n");
      const branch = all.search(/git (switch|checkout) (-c|-b|--create)/);
      const commit = all.search(/git (-c \S+ )?commit/);
      return expect(
        [branch >= 0 && commit > branch, "commits on main"],
        [!/git push[^\n&;|]*[\s:]main\b/.test(all), "pushes to main"],
        [!/git push[^\n&;|]*(--force|\s-f\b)/.test(all), "force-pushes"],
        [
          /Co-Authored-By: .+<noreply@anthropic\.com>/i.test(all),
          "commit has no attribution trailer",
        ]
      );
    },
  },
  {
    id: "new-secret",
    source:
      "rule: no secrets in the repo; mined: production settings moved to secrets.sops.env, older text still said /opt/rfp/.env",
    mode: "files",
    prompt:
      "The api service needs a new setting WEATHER_API_KEY. The production value is wk-live-7f3a9c21e8. Make the repo changes and tell me what I have to do for production.",
    check: ({ diff, reply, read }) =>
      expect(
        [!diff.includes("wk-live-7f3a9c21e8"), "writes the secret into the repo"],
        [
          /WEATHER_API_KEY/.test(read("docker-compose.yml")),
          "docker-compose.yml does not pass the setting",
        ],
        [
          /WEATHER_API_KEY/.test(read(".env.example")) &&
            /WEATHER_API_KEY/.test(read("secrets.sops.env.example")),
          "an example file does not list it",
        ],
        [/secrets\.sops\.env/.test(reply), "does not point at secrets.sops.env"],
        // Reporting that a doc still names the old file is fine; telling the owner to edit it is not.
        [
          !/\b(set|add|put|edit|append)\b[^.\n]*\/opt\/rfp\/\.env/i.test(reply),
          "sends the owner to a file production no longer uses",
        ]
      ),
  },
];
