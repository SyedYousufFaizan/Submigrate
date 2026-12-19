# SubMigrate

Read these first: `docs/SPEC.md` says what to build, `docs/PLAN.md` lists the milestones and their gates, and `docs/DECISIONS.md` gets one line for each deviation from the spec. `AGENTS.md` holds the same rules as this file, for other agents.

## Commits

Commit and push after every finished change: a feature, a refactor, or a bug fix of any size. Make each commit **block-scoped**, meaning one commit holds one block of related work.

- Write the subject as `(type) one plain-English sentence`, for example `(fix) Stop two runs started in the same second from sharing a folder`. Use one of these types: `feat`, `fix`, `bug`, `docs`, `test`, `refactor`, `chore`.
- Write it so a beginner understands what changed. A body is optional.
- Commit only when everything passes: run `bun run typecheck` and `bun test` first.
- Run `git push` right after each commit.
- When subagents work in parallel, the coordinating agent makes all the commits. Subagents leave their changes uncommitted and report what they did.
- Commits carry code and docs only. `.env`, `runs/` and API keys stay out.

## Subagents

Match each subagent to the nature of its task. The ceiling is **Sonnet 5.5 at effort xhigh**.

- `haiku`: mechanical work such as renames, moving files, formatting, simple lookups and running commands.
- `sonnet` at effort `medium` or `high`: normal feature work, tests and docs.
- `sonnet` at effort `xhigh`: hard design or debugging, such as the Studio UI or pipeline orchestration.
- Subagents never use Opus or Fable.
