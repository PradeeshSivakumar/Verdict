# Verdict – 10‑Phase Build Plan

> **Project:** Verdict — a GitHub App that reviews pull requests with low noise, evidence‑backed comments.
>
> **Stack:** TypeScript · Probot · Redis + BullMQ · Postgres (SQLite locally) · Docker · Claude API
>
> **Scope:** Node / TypeScript repos only (initially)

---

## Phase 1 — Scaffold and Webhook

**Goal:** Bootstrap the project, wire up Probot, and prove webhooks reach the app.

| Item | Detail |
|------|--------|
| Init npm package | name `verdict`, strict TypeScript, ESLint + Prettier |
| Folder layout | `src/`, `src/config/`, `src/handlers/`, `src/services/`, `src/jobs/`, `src/db/`, `src/types/` |
| Probot app | Register handlers for `pull_request.opened`, `pull_request.synchronize`, `pull_request.reopened` |
| Env config | `.env` with `APP_ID`, `PRIVATE_KEY`, `WEBHOOK_SECRET`, `WEBHOOK_PROXY_URL` |
| Local tunnel | Smee.io channel (or ngrok) so GitHub can reach `localhost` |
| Logging | Structured JSON logs via Probot's built‑in Pino logger |

**Acceptance criteria:** Opening a PR on a test repo logs the full event payload to the console.

---

## Phase 2 — Diff Fetch and MVP Review

**Goal:** Fetch PR context via the GitHub API, send it to Claude, and post a summary comment.

| Item | Detail |
|------|--------|
| Diff retrieval | `GET /repos/{owner}/{repo}/pulls/{pull_number}` with `Accept: application/vnd.github.diff` |
| Changed files | `GET /repos/{owner}/{repo}/pulls/{pull_number}/files` |
| PR metadata | Title, body, linked issues (via timeline or body regex) |
| File filtering | Skip lockfiles (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) and generated files (`*.d.ts`, `dist/`) |
| Claude call | Send filtered diff + PR description; request a concise summary |
| Comment posting | `POST /repos/{owner}/{repo}/issues/{pull_number}/comments` with the summary and the signature line `Reviewed by Verdict` |

**Acceptance criteria:** A test PR receives a coherent, single summary comment.

---

## Phase 3 — Inline Comments

**Goal:** Map findings to exact diff lines and post one batched review.

| Item | Detail |
|------|--------|
| Diff parser | Parse unified diff hunks → `{ file, line, side, hunkHeader }` |
| Structured output | Claude returns JSON matching a `Finding` schema: `{ file, line, side, severity, message }` |
| Batched review | Single call to `POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews` with `event: COMMENT` and an array of `comments` |
| Multi‑hunk support | Correctly handle files with multiple non‑contiguous hunks |
| Validation | Drop any finding whose `file:line` doesn't appear in the diff |

**Acceptance criteria:** Comments land on the correct lines, including multi‑hunk diffs.

---

## Phase 4 — Job Queue and Persistence

**Goal:** Make review processing async and durable; avoid duplicate work.

| Item | Detail |
|------|--------|
| BullMQ queue | Queue name `verdict:reviews`; webhook handler enqueues and returns `202` immediately |
| Worker | Processes jobs: fetch diff → analyse → post review |
| Database | Postgres in production, SQLite locally; tables: `prs`, `review_runs`, `findings` |
| Idempotency | One review run per `(repo, pr_number, head_sha)` tuple |
| Stale‑run cancellation | On new `synchronize` event, cancel any in‑progress run for the same PR |
| Redis connection | Shared `ioredis` instance for BullMQ; config via `REDIS_URL` |

**Acceptance criteria:** Pushing two commits in quick succession produces exactly one review of the latest commit.

---

## Phase 5 — Sandbox Runner

**Goal:** Execute untrusted PR code inside a locked‑down Docker container.

| Item | Detail |
|------|--------|
| Docker image | `verdict-sandbox` — read‑only base, Node LTS, no secrets mounted |
| Isolation | `--network none`, `--read-only`, `--cap-drop ALL`, CPU (`--cpus 1`), memory (`--memory 512m`), time limit (5 min) |
| Clone | Shallow clone of the PR branch into the container |
| Package‑manager detection | Look for `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, else npm |
| Dependency install | Run the detected package manager's install command |
| Structured results | Return JSON: `{ build: { success, stdout, stderr }, test: { success, stdout, stderr } }` |
| Fork‑PR safety | Fork PRs get the same (or stricter) sandbox; never mount host secrets |

**Acceptance criteria:** A failing build is captured as structured output; a fork PR cannot reach the network or read host files.

---

## Phase 6 — Tests, Coverage and Base‑Branch Comparison

**Goal:** Run tests on both branches, diff the results, and report only *new* problems.

| Item | Detail |
|------|--------|
| Base‑branch run | Run tests on `base` SHA inside the sandbox |
| PR‑branch run | Run tests on `head` SHA inside the sandbox |
| Failure diffing | Compare test results; classify each failure as **new** or **pre‑existing** |
| Coverage | Use `nyc` / `c8` to generate LCOV; compute coverage on changed lines only |
| Static analysis | Run `tsc --noEmit` and `eslint` inside the sandbox; capture JSON output |
| Report structure | `{ newFailures[], preExistingFailures[], uncoveredChangedLines[], tscErrors[], lintErrors[] }` |

**Acceptance criteria:** The system separately reports "new failure", "pre‑existing failure", and "uncovered changed lines".

---

## Phase 7 — Evidence‑Grounded Analysis

**Goal:** Every finding the model produces must cite concrete evidence.

| Item | Detail |
|------|--------|
| Enhanced prompt | Feed the model: diff + test results + coverage report + tsc/lint output |
| Finding schema | `{ file, line, severity, category, confidence: 0–1, evidence: string, evidenceSource: "test" | "coverage" | "type_error" | "lint" | "code" }` |
| Validation gate | Any finding missing the `evidence` field or with an empty string is **rejected** before posting |
| Evidence types | Test output snippet, coverage gap line range, tsc error message, ESLint rule violation, or a quoted code fragment from the diff |
| Signature line | Every posted comment ends with `Reviewed by Verdict` |

**Acceptance criteria:** Every posted comment cites its evidence; findings without evidence are never posted.

---

## Phase 8 — Noise Control

**Goal:** Minimise false positives and keep reviews focused.

| Item | Detail |
|------|--------|
| Confidence threshold | Drop findings below a configurable threshold (default 0.7) |
| Critic pass | A second Claude call tries to *refute* each surviving finding; anything successfully refuted is dropped |
| Linter dedup | If a finding duplicates a linter/tsc error already shown, merge or drop it |
| Comment cap | Maximum comments per review (default 8); rank by severity × confidence |
| LGTM short‑circuit | If all checks pass and zero findings survive → post a single line: `✅ LGTM — Reviewed by Verdict` |
| Follow‑up questions | For failing PRs, generate pointed questions that cite the specific failure |

**Acceptance criteria:** A clean PR gets only an LGTM. A PR with a seeded bug gets focused, ranked comments.

---

## Phase 9 — Agentic Context, Config and Feedback

**Goal:** Let the model explore the repo and learn from reviewer feedback.

| Item | Detail |
|------|--------|
| Tool use | Give Claude tools: `readFile`, `grep`, `findCallers`, `viewRelatedTests`; enforce a tool‑call budget (e.g. 10 calls) |
| `.verdict.yml` | Per‑repo config: `ignorePaths`, `severityFloor`, `commentCap`, `customRules[]` |
| `CONTRIBUTING.md` | Auto‑read and include in the prompt as project conventions |
| Feedback loop | Track comment outcomes: resolved ✅, dismissed ❌, 👎 reaction |
| Adaptive threshold | Use outcome history to raise/lower confidence bar for similar finding categories |

**Acceptance criteria:**
1. The model finds a bug visible only in a caller *outside* the diff (via tool use).
2. A previously dismissed comment type is suppressed in future reviews.

---

## Phase 10 — Evaluation and Hardening

**Goal:** Quantify accuracy, control costs, and ship.

| Item | Detail |
|------|--------|
| Benchmark suite | Collection of PRs with seeded bugs + known‑good PRs |
| Metrics | Precision, recall, false‑alarm rate per PR |
| Cost guardrails | Token budget per review; abort if exceeded; log cost per run |
| Rate‑limit handling | Respect GitHub API rate limits (retry with backoff); queue back‑pressure |
| Structured logging | JSON logs with `run_id`, `pr`, `sha`, `duration`, `cost`, `findingCount` |
| Dockerfile | Production multi‑stage build; `verdict-sandbox` image published alongside |
| Deployment | Docker Compose for local dev; deployment guide for production |
| README | Setup instructions, architecture diagram, demo GIF/video, results table |

**Acceptance criteria:** A results table showing e.g. *"caught X of Y seeded bugs with Z false alarms"* is produced and included in the README.

---

## Summary Timeline

```mermaid
flowchart LR
    P1["Phase 1\nScaffold"] --> P2["Phase 2\nMVP Review"]
    P2 --> P3["Phase 3\nInline Comments"]
    P3 --> P4["Phase 4\nJob Queue"]
    P4 --> P5["Phase 5\nSandbox"]
    P5 --> P6["Phase 6\nTests & Coverage"]
    P6 --> P7["Phase 7\nEvidence"]
    P7 --> P8["Phase 8\nNoise Control"]
    P8 --> P9["Phase 9\nAgentic & Config"]
    P9 --> P10["Phase 10\nEval & Ship"]
```

---

> **Convention reminders**
> - npm package: `verdict`
> - GitHub App name: `Verdict`
> - Per‑repo config: `.verdict.yml`
> - Docker image prefix: `verdict-sandbox`
> - Bot signature: `Reviewed by Verdict`
