# AGENTS.md — SEPAFlow Playwright AI QA

Working rules for every AI agent and human contributor in this repo.

**Precedence:** business behavior is defined by `tickets/PAY-*.md` and `specs/`. If the app disagrees with a ticket, the app is wrong. If any agent prompt (including `.opencode/prompts/playwright-test-healer.md`) conflicts with this file, **this file wins**.

## 1. Commands

Use these exact commands:

| Purpose | Command |
|---|---|
| Start the app under test | `npm run app` |
| Run the full test suite | `npm test` |
| Run UI tests | `npm run test:ui` |
| Run API tests | `npm run test:api` |
| Run integration tests | `npm run test:integration` |
| Triage failing tests | `npm run triage` |
| Required flaky check | `npx playwright test --repeat-each=3` |

- Run a single spec as `npx playwright test <path/to/file.spec.ts>`; add `--repeat-each=3` for the Definition of Done check.
- Never enable retries or re-run until green to mask flakiness.

## 2. Architecture & Folder Map

Strict separation of concerns. Do not blur these boundaries:

```
app/                  Product under test: SEPA API, UI, worker, SQLite storage.
                      MUST NOT contain test code, test fixtures, or test-only backdoors.
tickets/              Jira-style tickets (PAY-101, PAY-102, ...) = business source of truth.
specs/                Test plans derived from tickets.
tests/pages/          Page Object Models only (locators + user actions).
                      MUST NOT contain test() blocks, API seeding, or DB access.
tests/fixtures/       Custom Playwright fixtures, API clients, auth helpers, unique data factories.
tests/ui/             Browser/E2E specs (*.spec.ts).
tests/api/            HTTP/API contract specs (*.spec.ts).
tests/integration/    Cross-layer specs: API + worker + SQLite persistence + audit/queue events (*.spec.ts).
```

- Spec files live **only** in `tests/ui/`, `tests/api/`, or `tests/integration/`, named `*.spec.ts`. No new spec files at repo root.
- Tests consume fixtures/clients from `tests/fixtures/`; they do not hand-roll raw requests or hardcoded records inline.
- `app/` MUST NEVER import from `tests/`, `specs/`, or `tickets/`.

## 3. Locator & Wait Rules

- Locator priority — use the first that works, in this order:
  1. `getByRole`
  2. `getByLabel`
  3. `getByTestId`
- **Never** use CSS class selectors (`.btn-primary`), tag/attribute CSS chains, `:nth-child`, `:nth-of-type`, XPath, or `page.waitForTimeout()`. Do not use `waitForLoadState('networkidle')`.
- If no role/label/testid locator exists, add a stable `data-testid` (or proper label/role) in `app/` instead of falling back to CSS.
- Use Playwright web-first assertions only: `await expect(locator).toBeVisible()`, `toHaveText()`, `toContainText()`, `toHaveValue()`, `toHaveURL()`, `toHaveCount()`, `toBeEnabled()`. Never assert on one-shot `textContent()` / `isVisible()` return values.
- Use `expect.poll()` for async queue settlement (e.g. `PENDING` → `PROCESSING` → `SETTLED` or `AWAITING_APPROVAL`):
  ```ts
  await expect.poll(async () => (await api.getTransfer(id)).status, {
    timeout: 2_000,
    intervals: [25, 50, 100],
  }).toBe('SETTLED');
  ```
  Poll via API for state, then assert the UI with web-first assertions. No fixed sleeps anywhere.

## 4. Parallel-Safe Test Data

- Tests run fully parallel. Every test MUST be independent and order-agnostic.
- **Never** share mutable hardcoded records across tests (transfers, references, IBANs, IDs, users). Shared constants may be read-only at most.
- Every test generates unique data at runtime via factories in `tests/fixtures/`:
  - IBAN: `BE` + 14 digits with unique random digits (e.g. `BE${randomDigits(14)}`) that still satisfy `^BE[0-9]{14}$`.
  - Reference: unique per test, e.g. `PAY-101-${testInfo.testId}-${randomUUID().slice(0, 8)}`.
- Prefer seeding state through API fixtures (create transfer, capture returned `id`/`status`); never mutate SQLite directly from UI/API tests. Integration tests may read SQLite to verify persistence.
- Do not rely on leftover state, execution order, or `test.describe.serial()`. Do not create shared mutable records in `beforeAll()` that tests modify.
- Primary isolation strategy is unique data per test; teardown cleanup via API is optional, not a substitute for uniqueness.

## 5. Non-Negotiable Assertion Guardrails

- AI agents **MAY** repair broken locators or flaky waits **ONLY** when the application's business behavior matches the referenced ticket/spec and the assertion keeps the same meaning.
- AI agents are **STRICTLY FORBIDDEN** from:
  1. **Weakening assertions** — loosening matchers, removing checks, accepting multiple possible statuses/amounts/values, or wrapping assertions in try/catch to get green.
  2. **Changing expected financial/fee calculations** — amounts, limits (€50,000 / €5,000), status flows, 0.25% fee, €1.00 minimum, integer-cent rounding, totals, or audit expectations — to match buggy output.
  3. **Adding `test.skip()`, `test.fixme()`, `.only`, retries, or silent catches** to hide a product defect. (This explicitly overrides step 5 / the `test.fixme()` principle in `.opencode/prompts/playwright-test-healer.md`.)
- If business logic fails: **let the test fail**, do not merge a workaround, and document the defect with ticket ID, test name, expected vs actual, reproduction command, and suspected area (in the ticket or a defect note under `specs/`).
- Only modify `app/` when the task is explicitly to fix a product defect — never to make a test agree with wrong behavior.

## 6. Definition of Done

Every generated or edited test is done only when:

- It passes `npx playwright test --repeat-each=3` — 3/3 passes with **0 retries needed** and no flakes.
- Retries remain disabled (no config/CLI retries used to pass this check).
- The full suite (`npm test`) passes.
- It traces to at least one acceptance criterion in the relevant `tickets/PAY-*.md`.
- It follows all rules above: fixtures for unique data, allowed locators/wait patterns, no skip/fixme, no weakened assertions.
- If it fails because of a product defect, it stays failing (not skipped) and the defect is documented per Section 5.
