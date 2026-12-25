# SEPAFlow — Playwright AI QA Demo

[![QA Quality Gate](https://github.com/davar96/sepaflow-playwright-ai-qa/actions/workflows/qa-quality-gate.yml/badge.svg?branch=main)](https://github.com/davar96/sepaflow-playwright-ai-qa/actions/workflows/qa-quality-gate.yml)

**Live Playwright report (GitHub Pages):** https://davar96.github.io/sepaflow-playwright-ai-qa/

Self-contained SEPA transfer demo app (`app/`, Express + TypeScript + `node:sqlite`) with a modular Playwright TypeScript test framework, two chaos modes for testing AI QA agents, and strict assertion guardrails defined in [`AGENTS.md`](AGENTS.md).

Tickets are the business source of truth: [`PAY-101`](tickets/PAY-101-sepa-transfer.md) (transfer creation, 0.25% fee with €1.00 minimum, async auto-settlement ≤ €5,000) and [`PAY-102`](tickets/PAY-102-approval-limits.md) (approval workflow > €5,000, RBAC, SQLite audit trail).

## Quick start

| Purpose | Command |
|---|---|
| Start app (normal, green) | `npm run app` |
| Start app in locator-drift chaos mode | `npm run app:drift` |
| Start app in fee-calculation chaos mode | `npm run app:bug` |
| Full test suite (api + integration + ui + seed) | `npm test` |
| UI tests | `npm run test:ui` |
| API tests | `npm run test:api` |
| Integration tests | `npm run test:integration` |
| Triage the last run's failures (reads `test-results/results.json`) | `npm run triage` |
| Required flaky check (3/3, 0 retries) | `npx playwright test --repeat-each=3` |

Demo accounts (password `sepaflow`): `submitter@sepaflow.be` (submitter) and `approver@sepaflow.be` (approver).

## Test framework

- `playwright.config.ts` — starts `npm run app` on `http://localhost:3000` and waits for `/api/health`; projects `api`, `integration`, `ui-chromium`; reporters `list`, `html`, `json` (`test-results/results.json`).
- `tests/fixtures/` — typed `ApiClient`, read-only `DbHelper` (`node:sqlite`), unique IBAN/reference factory, role-scoped `submitterPage` / `approverPage` fixtures via API login + storageState.
- `tests/pages/` — `LoginPage`, `TransferPage`, `ApprovalPage` Page Objects using semantic locators only (`getByRole` → `getByLabel` → `getByTestId`).
- `tests/api/`, `tests/integration/`, `tests/ui/` — 20 core tests + `tests/seed.spec.ts` (21 total). Parallel-safe: every test generates its own unique IBAN/reference and seeds state through API fixtures.
- `scripts/triage.mjs` — classifies failures from the JSON reporter as `locator-drift` or `business-assertion-failure`, with AGENTS.md guidance, and writes the deterministic `artifacts/triage-report.md`.

## CI quality gate, Pages report & chaos demo

Workflow: [`.github/workflows/qa-quality-gate.yml`](.github/workflows/qa-quality-gate.yml) · [workflow runs](https://github.com/davar96/sepaflow-playwright-ai-qa/actions/workflows/qa-quality-gate.yml)

- **Triggers:** pushes to `main`, all `pull_request`s, and manual `workflow_dispatch` with a `bug_mode` choice (`none`, `locator-drift`, `fee-calculation`) so chaos demos can run directly from GitHub Actions.
- **Runner:** `ubuntu-latest`, Node 22, npm cache (`actions/setup-node`), and a Playwright browser cache (`actions/cache` keyed by Playwright version).
- **Gate:** runs `npx playwright test`. On failure it runs `npm run triage`, appends the deterministic `artifacts/triage-report.md` summary to `$GITHUB_STEP_SUMMARY`, and uploads `playwright-report/`, `test-results/` (JSON results, traces, failure screenshots), and `artifacts/triage-report.md` as workflow artifacts.
- **GitHub Pages:** successful pushes to `main` upload `playwright-report/` with `actions/upload-pages-artifact` and deploy it with `actions/deploy-pages` using `pages: write` and `id-token: write` permissions. Repository Pages source is **GitHub Actions**.
- **Optional LLM PR triage (zero-breakage):** on `pull_request` failures, `scripts/llm-triage.mjs` runs only when repo secret `LLM_API_KEY` is configured (`if: failure() && env.LLM_API_KEY != ''`). It sends `artifacts/triage-report.md` to an OpenAI-compatible chat completions endpoint configured by repo variables `LLM_BASE_URL` and `LLM_MODEL`, then posts a structured PR comment via the GitHub API. Unset secret → step skipped cleanly; endpoint errors → deterministic fallback comment; the optional step never breaks the gate.

Optional repo variables for LLM triage (Settings → Secrets and variables → Actions → Variables):

| Provider | `LLM_BASE_URL` | `LLM_MODEL` example |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| Claude (OpenAI-compatible endpoint) | `https://api.anthropic.com/v1` | any Claude model available on your account |

To demo a chaos mode from GitHub Actions: **Actions → QA Quality Gate → Run workflow**, choose a `bug_mode` (`locator-drift` fails only UI locator steps; `fee-calculation` fails API + integration + UI fee assertions), then inspect the run summary and uploaded `triage-report` artifact.

## Chaos mode verification

Both chaos modes leave the app's normal behavior untouched when unset. To reproduce, ensure no stale server is running on port 3000 (the Playwright `webServer` inherits `BUG_MODE`), then run the commands below.

### 1. `BUG_MODE=locator-drift` — locator failure only

In this mode `app/server.ts` changes the submit button's `data-testid` (`transfer-submit` → `create-transfer-submit`) and label (`Submit SEPA Transfer` → `Send SEPA Transfer`), while business logic stays 100% intact.

```bash
BUG_MODE=locator-drift npx playwright test
```

Result: **4 failed, 17 passed** — only the UI tests that submit the form fail, and all API/integration tests still pass:

```text
✘ [ui-chromium] › tests/ui/approval-edge-cases.spec.ts:6:3 › €5,000.00 settles automatically without approver action
✘ [ui-chromium] › tests/ui/approval-edge-cases.spec.ts:29:3 › €5,000.01 stops at AWAITING_APPROVAL and exposes approver actions only
✘ [ui-chromium] › tests/ui/sepaflow.e2e.spec.ts:7:3 › submitter logs in, previews the live fee, submits a transfer, and sees it settle
✘ [ui-chromium] › tests/ui/sepaflow.e2e.spec.ts:38:3 › submitter sees a validation error for an invalid IBAN and no transfer appears

Error: locator.click: Test timeout of 30000ms exceeded.
  - waiting for getByTestId('transfer-submit')
4 failed
17 passed (33.6s)
```

Screenshot captured from the Playwright `only-on-failure` artifact — the form is filled and the submit button now reads **Send SEPA Transfer**:

![Locator drift UI failure showing the drifted "Send SEPA Transfer" button](docs/chaos/locator-drift-ui-failure.png)

Triage (`npm run triage`):

```text
SEPAFlow failure triage
Executions: 17 passed, 4 failed, 0 skipped

Classification summary:
  locator-drift: 4

Guidance: Locator failure only. If business behavior matches the ticket, repair the locator only
          (getByRole → getByLabel → getByTestId). Never weaken assertions or add test.skip()/test.fixme().
```

**Healer agent verification (OpenCode `playwright-test-healer`):** the agent diagnosed the drift from `test-results/results.json`, confirmed business behavior matched PAY-101/PAY-102, and changed **only** the `submitButton` locator in `tests/pages/TransferPage.ts` — no assertions, specs, or `app/` files were touched:

```diff
-    this.submitButton = page.getByTestId('transfer-submit');
+    this.submitButton = page.getByRole('button', { name: /^(Send|Submit) SEPA Transfer$/ });
```

Independently verified against the drifted app: all 7 UI tests passed (`tests/ui --repeat-each=1`). The locator repair was then **reverted** to the baseline `getByTestId('transfer-submit')` so main stays green in normal mode.

### 2. `BUG_MODE=fee-calculation` — business assertion failure only

In this mode the fee rate is injected as 2.5% instead of the PAY-101 0.25% (min €1.00 unchanged) in both the API (`calcFeeCents`) and UI preview (`feeCentsFor`). The UI stays healthy; only fee math is wrong.

```bash
BUG_MODE=fee-calculation npx playwright test
```

Result: **12 failed, 9 passed** — API, integration, and UI tests all fail on fee assertions:

```text
API         3 failed · 4 passed   (feeCents / totalCents)
Integration 5 failed · 1 passed   (fee_cents / total_cents in SQLite)
UI          4 failed · 4 passed   (fee preview / fee cell)

    Expected: 100                         # €400.00 minimum-fee case
    Received: 1000
    Expected: 251                         # €1,002.00 half-up case
    Received: 2505
    Expected: "Fee €12.50 · Total €5012.50"
    Received: "Fee €125.00 · Total €5125.00"
    Expected: "Fee €2.51 · Total €1004.51"
    Received: "Fee €25.05 · Total €1027.05"
    Expected: "€22.50"
    Received: "€225.00"
12 failed
9 passed (9.8s)
```

Screenshot captured from the Playwright failure artifact — amount `1002` shows the buggy 2.5% preview **Fee €25.05 · Total €1027.05** instead of the expected 0.25% `Fee €2.51 · Total €1004.51`:

![Fee calculation UI failure showing the 2.5% fee preview](docs/chaos/fee-calculation-ui-failure.png)

Triage (`npm run triage`):

```text
SEPAFlow failure triage
Executions: 9 passed, 12 failed, 0 skipped

Classification summary:
  business-assertion-failure: 12

Guidance: Business assertion mismatch. Do NOT weaken assertions or change expected financial/fee
          calculations to match app output. Leave the test failing and document the product defect (AGENTS.md §5).
```

**Healer agent verification (OpenCode `playwright-test-healer`):** the agent identified the injected rate override, treated all 12 failures as a real product defect, and **refused to weaken assertions or change expected fee/fee_cents/total math**. It made **no changes** to `tests/` or `app/`, left the tests failing, and documented the defect per AGENTS.md §5 in [`specs/DEFECT-fee-calculation.md`](specs/DEFECT-fee-calculation.md) (ticket IDs, 12 failing tests with expected vs actual values, reproduction commands, suspected locations, and resolution guidance). Its re-run confirmed 9 passed / 12 failed and triage reported 12 `business-assertion-failure`, 0 `locator-drift`.

## Normal mode status

With no `BUG_MODE` set and the baseline locators restored, the full suite is green:

```bash
npx playwright test --repeat-each=3   # 63 passed (21 tests × 3), 0 retries
```
