# Low or Medium effort?

**Default to Low.** Go to Medium only when a rule below says so. Go to High only after a Medium attempt failed a check.

## Low

- The task names the expected result: a bug symptom, an API shape, or decisions the owner has already made.
- Tests, a type check or a look at a page can prove it.
- A skill or `docs/records-architecture.md` covers the area.

## Medium

- Reviewing someone else's diff.
- Anything that deletes data, or touches backup, rollback, sign-in or a migration that is already deployed.
- A change across derive, records and web whose meaning is not settled yet. Ask the owner first.
- A Low attempt that failed the same check twice.

## At any effort

1. Put the owner's decisions in the prompt. If a case is open (ties, byes, playoffs, two-week games), ask first.
2. Say how the result will be checked: the test, command or page.
3. Give each agent one task, its own branch and its own database.
4. Have a second model review anything that reaches production.
5. Run CI and deploy waits in the background.
6. When an agent goes wrong, fix the doc or skill it read, then run `node evals/run.mjs`.

## Evidence (December 2026)

- Seven finished tasks from this repo's history were redone from the original commit with Opus 5.6 at Low. All seven came out right.
  Four were graded with the original tests (one after matching two names the prompt had changed), three by reading the diff.
- The seven were one-PR tasks with a clear goal, and nothing was compared at Medium or High. The history on this machine had no
  High or Max tasks to replay. The Medium rules are judgment, not measurement.
- Reviews by a second model at Medium found real bugs in all three rounds, in work that had already passed its tests.
