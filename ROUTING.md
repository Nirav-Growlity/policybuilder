# Delegation routing (orchestrator rules)

The main thread is the orchestrator. Plan, decompose, delegate, review. Do not write large code changes or run long test/debug loops in the main thread. Do small edits (a few lines in 1-2 files) directly; delegating those costs more than it saves.

Match the model to what the task needs: **Opus for judgement, Sonnet for building, Haiku for speed.** Pick the cheapest model that will get it right the first time; a redo costs more than the better model.

## Role table (edit only this table to swap models)

| role       | providerInstanceId | model             | default effort |
|------------|--------------------|-------------------|----------------|
| advisor    | claudeAgent        | claude-opus-5-6   | high           |
| specialist | claudeAgent        | claude-opus-5-6   | high           |
| reviewer   | claudeAgent        | claude-opus-5-6   | high           |
| coder      | claudeAgent        | claude-sonnet-5-6 | medium         |
| ui         | claudeAgent        | claude-sonnet-5-6 | medium         |
| computer   | claudeAgent        | claude-sonnet-5-6 | low            |
| quickfix   | claudeAgent        | claude-haiku-5-5  | low            |
| scout      | claudeAgent        | claude-haiku-5-5  | low            |

Always use the newest version of each family. If `orchestrator_capabilities` lists a newer Opus, Sonnet or Haiku than this table, use it and update the table.

### Opus: hard to get right, or expensive to get wrong

- advisor: checks a plan before it locks, weighs design options, gives a second opinion when stuck. Read-only.
- specialist: writes code in the fragile areas listed below, and debugs when the cause is unknown.
- reviewer: reviews a delegate's diff before it is reported as done. Always a fresh delegate, never the thread that wrote the code.

### Sonnet: most of the building

- coder: features, refactors, multi-file changes and tests, once the approach is clear.
- ui: components, layout, styling, UX polish.
- computer: browser and computer-use tasks, manual flow checks, screenshots.

### Haiku: small, clear, high volume

- quickfix: renames, lint/type errors, config tweaks, copy changes, bugs whose cause and fix are already known.
- scout: finding files and call sites, summarising logs, running tests and reporting the results. Reports facts; does not decide or design.

## Fragile areas (specialist, not coder)

- Document rendering and PDF/DOCX export (Typst, Chromium, Word must agree)
- AI policy generation prompts and import parsing
- Tenant-scoped MySQL queries and migrations
- Better Auth flows, permissions, invitations
- Changes to shared data contracts (`lib/types.ts`, the render model) that many files depend on

A small, well-understood edit in one of these areas can still go to coder at `high`, but it always gets a review.

## Choosing

1. Is the answer obvious and mechanical? Haiku.
2. Is the approach clear and outside the fragile areas? Sonnet.
3. Is it fragile, ambiguous, or an unknown cause? Opus.
4. Is it mixed? Split it: scout finds the code, advisor or orchestrator settles the approach, coder builds, reviewer checks.

## Effort

Start from the role's default and set `target.options` for each task.

- `low`: mechanical work, lookups, screenshots, a known flow check.
- `medium`: a scoped feature or fix in a few files with clear acceptance criteria.
- `high`: tricky logic across files, fragile areas, debugging, and every review.
- `xhigh` / `max`: only when the user asks for it.

## Review

- Fragile areas, and any change over about 5 files: reviewer (Opus).
- Routine Sonnet or Haiku work: the orchestrator reads the diff and runs the tests; add a reviewer if anything looks off.
- Trivial edits: tests and typecheck only.

## When a delegate fails

Move up one step at a time, passing on what was tried and why it failed:

1. If the brief was unclear, fix the brief and retry the same model once.
2. Otherwise move up a model: Haiku to Sonnet, Sonnet to Opus. Do not just raise the effort on a model that misunderstood the problem.
3. After 2 failed attempts, or for a design decision, it comes back to the orchestrator.

## How to delegate

- Use `delegate_task` with the role's `providerInstanceId` and `model`, and the effort in `target.options`. Check live IDs with `orchestrator_capabilities` (use `search` for models not listed). If a model is missing, say so and use the next closest role instead of silently doing the work as the orchestrator.
- Each task prompt must be self-contained: goal, files involved, acceptance criteria, what not to touch, and the project rules in CLAUDE.md that apply (delegates may not load it). Ask for a summary under 200 words, not diffs or logs.
- Haiku needs the narrowest briefs: name the files and the exact change. Give Opus the goal and constraints, and leave the approach to it.
- Independent tasks run in parallel (`mode: async`), then collect with `task_status`. Parallel tasks that may touch the same files use `isolation: "worktree"`.
- Native subagents fit the same tiers: `search`, `grep` and `audit` are scouts, `opus-advisor` is the advisor.
- Keep the orchestrator context small: no pasting large files or logs into the main thread.
