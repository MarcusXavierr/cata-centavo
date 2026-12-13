# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`cata-centavo` is an MCP server that exposes Brazilian Open Finance data (via Pluggy) to an agent. The binary is a CLI whose default mode — no argument — is the MCP server over stdio.

`docs/adr/0001-stack-and-architecture.md` is the source of truth for every engineering decision here, including the ones still open. **Read the relevant section before implementing anything.** It is long, and it flags which phases are safe to start (0 and 0.5) and which depend on unanswered questions. When the ADR and this file disagree, the ADR wins.

## Commands

**Run `nvm use` first.** This machine's default node is v18, and the failure mode is misleading: a single test file dies with `ERR_UNKNOWN_FILE_EXTENSION`, while `npm test` reports `# tests 0` and exits 0 — a green run that executed nothing.

```bash
nvm use                  # reads .nvmrc → v24.15.0

npm run dev              # run the CLI from source (node executes .ts directly)
npm run typecheck        # tsc --noEmit — this is the linter, see below
npm run lint             # eslint as a sensor: warnings inform, errors fail
npm run deps             # dependency-cruiser — architecture rules, errors fail
npm test                 # node --test, finds tests/**/*.test.ts
npm run test:watch
npm run build            # tsc -p tsconfig.build.json → dist/
```

On demand, not part of the sequence above:

```bash
npm run mutation         # stryker over src/core + src/pluggy, then the agent report (~50s)
npm run mutation:report  # re-render the last report without re-running
```

Run a single test file or a single test:

```bash
node --test tests/cli/dispatch.test.ts
node --test --test-name-pattern="unknown command"
```

**Always run `npm run typecheck` before `npm run lint` before `npm run deps` before `npm test`.** Node strips types without checking them: `const x: number = "string"` runs fine. Without `tsc`, the project has no type checking at all. Typecheck first, then lint, then dependency rules, then tests, then build — the same order CI uses.

## The sensors sidecar

`sensors` runs all of the above on intervals in the background and answers with a summary instead of six tool invocations' worth of output. Installed globally with `uv tool install git+https://github.com/birgitta410/sensors-cli`; it is not a devDependency, and everything works without it.

**Always go through `.sensors/cli.sh`, never a bare `sensors`.** Fedora's `lm_sensors` package owns `/usr/bin/sensors`, so on this machine the name belongs to two programs and which one answers depends on PATH order. It works in an interactive shell and fails in anything with a sanitized environment. `cli.sh` resolves the right one and forwards.

```bash
.sensors/cli.sh start .          # background; the eight runners in .sensors/cata-centavo.sensors.yaml
.sensors/cli.sh start --show .   # foreground, live table
.sensors/cli.sh check .          # what to read: one table, exit 1 if a sensor failed
.sensors/cli.sh stop .
```

**Read `.sensors/cli.sh check .` instead of running the checks by hand when it is running.** A `Stop` hook in `.claude/settings.json` runs it at the end of every turn and blocks on a failure. It stays silent when the sidecar is not running, so starting it is optional.

Reading the table: `structure` and `types` describe things that fail the build. `lint` warns. `cov` and `mut_state` are informational and should not be chased. `mutation` is triggered rather than scheduled, but `start` fires it once, so starting the sidecar costs Stryker's 48 seconds.

Design and the traps found on Linux: `docs/plans/2026-07-26-sensors-sidecar-design.md`.

## Runtime constraints that bite

- **Node 24 (`.nvmrc` = v24.15.0)**, native type stripping, no `tsx`/`ts-node`, no build step in dev.
- **Development needs Node 24; the published package needs only 22.13** (`engines`). The two floors differ because the package ships compiled `.js` and nobody installing it strips types. Do not "fix" the mismatch by raising `engines` — and do not lower `.nvmrc`, because Node 22.13 cannot run `.ts` at all: `node --test` there reports `# tests 0` and exits 0. ADR §3.
- **No `enum`, no parameter properties** (`constructor(private x)`). `erasableSyntaxOnly` rejects them at tsc time because they crash at runtime with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`. Use a `const` object plus a derived union — see `src/cli/dispatch.ts` for the pattern.
- **Source files import `.ts` extensions** (`from "./balance.ts"`). `rewriteRelativeImportExtensions` turns them into `.js` on build.
- **Nothing but JSON-RPC may reach stdout.** In server mode stdout *is* the protocol channel. Every human-facing message, log line and error goes to stderr, always — including any fallback path in a logger.
- `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are on deliberately. The first guards the pagination loops where a bad index means missing money; the second enforces "absence is `NULL`, never `''`".

## Architecture

```
src/
├── core/          business rules. no fetch, no sqlite, no SDK
│   └── contracts.ts    interfaces core requires of whoever serves it
├── pluggy/        client.ts · transport.ts · mapper.ts · errors.ts · wire.ts
├── storage/       db.ts · schema.sql · store.ts
├── mcp/           server.ts · format.ts · tools/
├── cli/           init.ts · doctor.ts · dispatch.ts
├── config.ts
└── bin/cata-centavo.ts
tests/             mirrors src/, plus fakes/ and fixtures/
```

**The rule holding it together:** `src/core/` imports nothing from `src/pluggy/`, `src/storage/` or `src/mcp/`. Contracts live in `core/contracts.ts` because the interface belongs to the consumer, not the implementer. `.dependency-cruiser.js` enforces this, along with the cycle, orphan and composition-root rules that only exist in the graph.

No `services/`, no `utils/`, no `ports/`/`adapters/`. Tests live in `tests/`, not colocated, which is what lets the build tsconfig be `include: ["src"]`.

**Two storage abstractions, deliberately kept apart:** a sealed KV for secrets (AES-256-GCM via `node:crypto`, opaque to SQL) and a typed relational cache for data. Do not generalize one `Store` over both — the sealed values cannot participate in a query, and category derivation happens *inside* the SQL.

**Two SQLite files** (`node:sqlite`, zero native deps): `cache.db` under `XDG_CACHE_HOME` is droppable and rebuilt from Pluggy; `data.db` under `XDG_DATA_HOME` holds overrides, rules and closing days and is never dropped. Versioned with `PRAGMA user_version`.

**Speak the user's domain, not Pluggy's.** Tools take `connectionId`, never `itemId`. The vocabulary mapping stays inside `pluggy/mapper.ts`.

**Derive, don't store.** A transaction's category is computed at read time by one SQL query (`COALESCE` over override → counterparty → MCC). Never materialize a `category` column.

## Development guidelines

### Code quality process

1. `npm run typecheck` before `npm run lint` before `npm run deps` before `npm test` — the typecheck catches what the test runner never will.
2. All four must pass before you consider a change done. CI runs typecheck → lint → deps → test → build.
3. The devDependency list grows only by a written decision in `docs/plans/`, recording what it costs and what it buys. Dependency minimalism is a stated value of this project (ADR §5), not an accident. It currently stands at seven: `typescript`, `@types/node`, `eslint`, `typescript-eslint`, `dependency-cruiser`, and the two Stryker packages.

### No defensive code for situations that cannot happen

Before adding a branch, `try/catch`, custom error, bound, or normalization that guards against a situation, **prove the situation can happen**. Check the real source of the value: what Pluggy actually returns (the fixtures in `tests/fixtures/`, the Pluggy docs, a throwaway probe against the real API), the SQLite schema, the caller. If the evidence says it can't happen, or that the generic path already handles it, don't write the guard. When you do keep a guard, the evidence goes in the commit message or the PR, not in a code comment.

Ask three questions:
1. **Can it happen?** Look at what really produces the value, not at what the type allows. A Zod schema that accepts `unknown` does not mean any value will arrive.
2. **If it happens, does special handling change the outcome?** A Pluggy outage or an unreadable `data.db` breaks every tool at once, and a hand-built error for it tells the user nothing the generic one doesn't. Let it fail. This is not the `isError` rule under "MCP tool development": that one covers states the model can act on, such as revoked consent or an unknown `connectionId`. This one covers states nobody can act on.
3. **Can the case be defined away?** Prefer an API whose normal semantics cover the case over a special path for it.

References:
- John Ousterhout, *A Philosophy of Software Design*, 2nd ed. (2021), ch. 10 "Define Errors Out of Existence". §10.2: *"This leads to an over-defensive style where anything that looks even a bit suspicious is rejected with an exception, which results in a proliferation of unnecessary exceptions that increase the complexity of the system."* §10.8 "Just crash?": *"In most applications there will be certain errors that are not worth trying to handle. Typically, these errors are difficult or impossible to handle and don't occur very often."*
- Google Engineering Practices, [What to look for in a code review: Complexity](https://google.github.io/eng-practices/review/reviewer/looking-for.html#complexity): reviewers should push back on over-engineering, *"where developers have made the code more generic than it needs to be, or added functionality that isn't presently needed by the system"*, and encourage developers *"to solve the problem they know needs to be solved now, not the problem that the developer speculates might need to be solved in the future."*
- Martin Fowler, [Yagni](https://martinfowler.com/bliki/Yagni.html) (2015): a "presumptive feature" has a cost of build and a cost of carry (the complexity everyone pays to read and change the code around it), even when it is never used.

### Style

Prefer `if` over the ternary operator in the large majority of cases. A `no-restricted-syntax` rule against `ConditionalExpression` runs as a `warn` sensor in `eslint.config.js`, with a custom message — advisory, not a gate — so the rare justified ternary stays legal via `// eslint-disable-line no-restricted-syntax -- reason`, and `local/require-disable-reason` keeps that justification visible in the diff.

### Comments

**Avoid comments. Write docblocks instead.** A `/** */` above an exported function, type or non-obvious constant is welcome; inline commentary explaining *what* the next three lines do is not — extract a named function. Comments that survive are the ones recording a decision the code cannot express: a runtime gotcha, an ADR reference, a "this looks wrong and here is why it isn't".

Run text through the `humanizer` skill when writing prose (docblocks, README, PR descriptions) to strip AI tells. You don't need to use it to write designs and plans

### Testing

- **TDD, always.** Red → green → refactor. Write the failing test before the implementation.
- **Look for an existing test file before creating a new one.** `tests/` mirrors `src/`; a new case usually belongs in a file that already exists.
- **Prefer table tests** over several near-identical `it()` blocks: one array of cases, one loop, one assertion body. `tests/cli/dispatch.test.ts` iterates `Object.values(COMMANDS)` in that spirit.
- Pure logic (normalization, category resolution, mapping) is tested in `tests/core/` with no I/O.
- Storage is tested against SQLite `:memory:`, including the two-file `ATTACH` form.
- External dependencies are faked from `tests/fakes/` — `fake-bank.ts`, `fixed-clock.ts`, `fake-store.ts`. Those live outside `src/` precisely so production code cannot import them.
- `t.mock.timers` covers the injectable `Clock` and freshness rules; no fake-timer library.
- Capture raw Pluggy JSON as fixtures in `tests/fixtures/` — but the repo is public, so never commit real statements.
- **Every tool parameter needs a test proving it reaches the request.** The prior Go implementation shipped a declared filter that was parsed, validated and then never read.
- **`npm run mutation` is what checks the rule above.** A green suite proves the tests ran, not that they assert. Run it when you have added or changed tests in `src/core/` or `src/pluggy/`, read the survivors, and either write the missing assertion or suppress with a reason (`// Stryker disable next-line <Mutator>: why`). It never fails the build. See `docs/plans/2026-07-26-mutation-testing-design.md`.

### MCP tool development

- Every tool description follows the same three-part template, because descriptions are the only discovery surface a model gets:

  ```
  <one line: what it does>

  Use this tool when:
  - <situation>

  Returns: <what comes back, in domain terms>
  ```

- Validate input with Zod at the boundary. Categories are a closed list — free-form strings let an agent invent `alimentacao` and `alimentação` in one database.
- Return **our** shape, never Pluggy's pagination envelope. Aggregates by default; detail through explicitly bounded paths with a hard cap.
- Decide per failure whether it is a protocol error or `isError` tool content. Anything the model should recover from — revoked consent, unknown `connectionId`, legitimately empty bills — must be readable content, or the loudest designed failure lands in the channel the model cannot see.
- Never `process.exit` from a provider or client layer. `init` and `doctor` exist to *report* credential and connectivity failures, and they cannot report a condition that kills the process. Client construction is pure; connect on first use.
- Strip only `null`/`undefined` when serializing — never falsy values. A balance of exactly `0` disappearing is a financial bug.
- Never let money pass through a JS `number`. Pick integer cents or strings and hold the line at every boundary.
- Rate limiting belongs inside the single HTTP send function, so a new endpoint cannot forget it.
- Paginate to the reported `totalPages`, with `pageSize = 500`. Terminating on a short page is how aggregates get silently computed over a fraction of the data.

## Releasing

**Merging and releasing are separate events.** `ci.yml` runs on every PR and every push to `main`. `.github/workflows/release.yml` runs on nothing but a `v*` tag. Most merges are not a release, and the tag is where you decide which ones are.

Cutting one:

```bash
$EDITOR CHANGELOG.md          # the section for the new version, by hand
git commit -am "docs: changelog for 0.2.0"
npm version minor             # bumps package.json, commits, tags v0.2.0
git push --follow-tags        # this is what releases
```

- **The `CHANGELOG.md` is written by hand, and the release fails without a `## <version>: <date>` section matching the tag.** That is deliberate. 0.1.2 shipped with no entry at all, which is the failure this guards.
- Never run `npm publish` locally. `prepublishOnly` protects anyone who tries, but the tag is the only supported path.
- The publish authenticates through **Trusted Publishing (OIDC)** — there is no npm token anywhere. npmjs.com stores that trust against the *filename* `release.yml` and against `repository.url` in `package.json`. Renaming either one revokes the right to publish, and the failure only appears at the next tag.
- The release job runs on Node 24 rather than the 22.13 floor in `engines`, because trusted publishing needs npm ≥ 11.5.1. Do not "fix" that gap downwards.
- `main` has no branch protection today. If it gets some, `npm version` will have to go through a PR.

### Changelog entries

One bullet per feature or fix. Name the thing **once**, as the head of that bullet, and hang its details off it as sub-bullets:

- **`getInvestments`** — active investment positions, per connection.
  - Balances and totals grouped by currency
  - `connectionId` filter, cursor pagination up to 100 per call
  - An unavailable connection is reported, never counted as zero

Sub-bullets are fragments, not sentences: no trailing period, no second clause. The head bullet says what the thing is, the sub-bullets say what it does.

**Never repeat a lead-in across sibling bullets.** The 0.2.0 entry shipped as three bullets that each opened with the same bolded tool name and a colon, each two or three sentences long. It reads as generated, and it puts README-depth prose into a file people scan to see what changed.

## Working agreement

**Start every feature with:** "Let me research the codebase and create a plan before implementing."

Research → Plan → Implement → Validate. Propose the approach and confirm it before building; run typecheck and tests after.

- **Do not commit unless asked.** Not at the end of a task, not "to be safe".
- Prefer a simple, functional, testable shape over a flexible one. We ship useful software.
- Keep functions small. If a comment is needed to explain a section, that section is a function.
- This is always a feature branch: delete old code outright. No `processV2`, no `handleNew`, no deprecation shims, no "removed code" comments, no migration code unless asked for.
- Explicit over implicit: clear names over clever abstractions, direct dependencies over service locators.
- When stuck, stop — the simple solution is usually right. When choosing, ask: "A (simple) vs B (flexible), which do you prefer?"
- Batch independent work: parallel reads and searches in one message, related edits grouped.

# Language
Always use English in the code, comments and documentation.

# GIT
Don'e EVER use git worktrees unless I ask you to.
