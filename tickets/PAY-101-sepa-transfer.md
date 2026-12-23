# PAY-101 — SEPA transfer creation and automatic settlement (≤ €5,000)

| Field | Value |
|---|---|
| **Key** | PAY-101 |
| **Type** | Story |
| **Priority** | High |
| **Status** | To Do |
| **Component** | SEPAFlow app (`app/`) |
| **Labels** | `sepa`, `transfers`, `fees`, `validation`, `async-worker` |
| **Related** | PAY-102 (approval limits for transfers > €5,000) |

## Summary

As a **submitter** user, I want to create a SEPA transfer with a validated Belgian IBAN, validated EUR amount, and deterministic transfer fee, and have transfers up to and including €5,000 settled automatically by an async worker, so that low-value payments complete without manual intervention.

## Description

The app exposes a transfer creation flow (UI + API) used by a submitter. On creation the transfer is validated, the transfer fee is calculated server-side, and the transfer is persisted in SQLite with initial status `PENDING`. An async background worker picks up queued transfers:

- Transfers with amount **≤ €5,000.00** move automatically `PENDING → PROCESSING → SETTLED` within ~300 ms.
- Transfers with amount **> €5,000.00** are routed to approval per PAY-102 (`PENDING → AWAITING_APPROVAL`) and MUST NOT be auto-settled by this worker.

Every queue transition is logged as a queue event.

## Business Rules

### BR-1 — IBAN validation

- A valid IBAN is **exactly** `BE` followed by **14 digits** (16 characters total), case-sensitive uppercase, no spaces: regex `^BE[0-9]{14}$`.
- Invalid IBANs are rejected with HTTP `400` and a validation error; no transfer is created and no events are emitted.
- Valid examples: `BE68539007547034`, any uniquely generated `BE` + 14 digits.
- Invalid examples: `BE6853900754703` (13 digits), `BE685390075470345` (15 digits), `BE6853900754703A` (non-digit), `NL91ABNA0417164300` (wrong country), `BE68 5390 0754 7034` (spaces), lowercase `be68539007547034`, empty string.
- Mod-97 checksum validation is **out of scope**; format only.

### BR-2 — Amount validation

- Currency is EUR. Amount MUST be **> €0.00** and **≤ €50,000.00**.
- Rejected with HTTP `400` and a validation error (no transfer, no events) when amount is:
  - `0`, negative, missing, non-numeric, or non-finite;
  - greater than `50000.00` (e.g. `50000.01`).
- Boundary values: `0.01` is accepted; `50000.00` is accepted; `0.00` is rejected; `50000.01` is rejected.

### BR-3 — Deterministic transfer fee

- Fee rate is **0.25%** of the transfer amount, with a **minimum fee of €1.00**, rounded to **integer cents** using round-half-up.
- Computed server-side in integer cents to avoid floating-point drift:
  `feeCents = max(100, roundHalfUp(amountCents * 25 / 10000))`
- Fee is stored on the transfer and returned by the API. `total = amount + fee`.
- Reference values (must be asserted exactly in tests):

| Amount | Calculation | Fee | Total debit |
|---|---|---|---|
| €0.01 | 0.25% = €0.000025 → below min | €1.00 | €1.01 |
| €10.00 | 0.25% = €0.025 → below min | €1.00 | €11.00 |
| €400.00 | 0.25% = €1.00 | €1.00 | €401.00 |
| €1,000.00 | 0.25% = €2.50 | €2.50 | €1,002.50 |
| €1,002.00 | 0.25% = €2.505 → half-up | €2.51 | €1,004.51 |
| €1,234.60 | 0.25% = €3.0865 → half-up | €3.09 | €1,237.69 |
| €5,000.00 | 0.25% = €12.50 | €12.50 | €5,012.50 |
| €12,345.67 | 0.25% = €30.864175 → half-up | €30.86 | €12,376.53 |
| €50,000.00 | 0.25% = €125.00 | €125.00 | €50,125.00 |

### BR-4 — Initial status

- On successful creation the transfer is persisted in SQLite with status `PENDING` and the creation response returns status `PENDING`.
- A `transfer.created` event is recorded with the transfer ID and actor.

### BR-5 — Async worker auto-settlement (amount ≤ €5,000.00)

- For amounts **≤ €5,000.00** (including exactly €5,000.00), the background worker moves the transfer:
  `PENDING → PROCESSING → SETTLED` automatically, targeting ~300 ms from creation.
- Each transition is recorded as an ordered queue event: `transfer.processing`, then `transfer.settled` (with `transferId`, `fromStatus`, `toStatus`, actor = system/worker, timestamp). `PROCESSING` MUST precede `SETTLED` and timestamps MUST be non-decreasing.
- Each queue event is also logged by the worker as a structured log line (e.g. `[queue] transfer.processing transferId=...`).
- The transfer MUST NOT skip `PROCESSING`, and once `SETTLED` it MUST NOT transition again.

### BR-6 — Threshold handoff to PAY-102

- Transfers with amount **> €5,000.00** are **not** settled by this flow. They are routed to `AWAITING_APPROVAL` per PAY-102 and remain there until an approver decision.
- Exactly `€5,000.00` settles automatically; `€5,000.01` requires approval.

## Acceptance Criteria

- **AC-1** Given a submitter creates a transfer with a valid IBAN (`BE` + 14 digits), amount €100.00, and a unique reference, when the request succeeds, then HTTP `201` is returned with `status: "PENDING"`, `fee: 1.00`, `total: 101.00`, `currency: "EUR"`, and a persisted transfer ID.
- **AC-2** Given invalid IBAN values (wrong prefix, wrong digit count, non-digit, spaces, lowercase, empty), when a transfer is submitted, then HTTP `400` is returned with a validation error, no transfer is persisted, and no events exist for the request.
- **AC-3** Given invalid amounts (`0`, `-10.00`, `50000.01`, `abc`, missing), when a transfer is submitted, then HTTP `400` is returned with a validation error and no transfer/events are persisted; `0.01` and `50000.00` are accepted.
- **AC-4** Given any accepted amount, when the transfer is created, then the stored/returned fee matches BR-3 exactly for every reference value in the table (including €1.00 minimum and €1,002.00 → €2.51 half-up rounding).
- **AC-5** Given a transfer of €5,000.00 or less (including €1.00 and exactly €5,000.00), when the worker processes it, then within ~300 ms the status transitions `PENDING → PROCESSING → SETTLED`, the final status is `SETTLED`, `transfer.processing` precedes `transfer.settled` in the ordered event audit log, and the worker emitted queue log lines for both transitions.
- **AC-6** Given a transfer of €5,000.01, when the worker processes it, then it does **not** reach `PROCESSING` or `SETTLED`; it ends in `AWAITING_APPROVAL` (PAY-102).
- **AC-7** Given a transfer was created with reference X, when fetched via API, then the IBAN, amount, fee, total, reference, currency, status, and timestamps are persisted and returned consistently.

## Test Scenarios (for QA automation)

| Layer | Scenario |
|---|---|
| API (`tests/api/`) | Valid creation returns 201 + PENDING + correct fee/total (AC-1, AC-4) |
| API (`tests/api/`) | IBAN validation matrix — valid/generated IBAN accepted; each invalid format → 400 (AC-2) |
| API (`tests/api/`) | Amount validation matrix — 0, negative, > 50,000, non-numeric → 400; 0.01 and 50,000.00 accepted (AC-3) |
| API (`tests/api/`) | Fee table parametrized over all BR-3 reference amounts, incl. min fee and half-up rounding (AC-4) |
| Integration (`tests/integration/`) | ≤ €5,000 (e.g. €25, €5,000) settles PENDING → PROCESSING → SETTLED via `expect.poll()`, ordered events, queue log lines present (AC-5) |
| Integration (`tests/integration/`) | €5,000.01 lands in AWAITING_APPROVAL and is never auto-settled (AC-6) |
| UI (`tests/ui/`) | Submitter creates a valid transfer via the form; sees PENDING then SETTLED status and correct fee via web-first assertions (AC-1, AC-4, AC-5) |
| UI (`tests/ui/`) | Invalid IBAN and invalid amount show validation errors and do not create a transfer (AC-2, AC-3) |

Timing note: assert event ordering and final status strictly. For the ~300 ms target, measure elapsed time with a CI-safe upper bound (≤ 1,000 ms) while polling with `expect.poll()`; never use `page.waitForTimeout()`.

## Technical Notes (reference contract)

- Persistence: SQLite. Transfers table stores `id`, `iban`, `amount_cents`, `fee_cents`, `currency`, `reference`, `status`, `actor/submitter`, timestamps. Money is handled in integer cents.
- Suggested endpoints:
  - `POST /api/transfers` — body `{ "iban": "BE...", "amount": 100.00, "reference": "unique-ref" }` → `201` with `{ id, iban, amount, fee, total, currency, reference, status, createdAt }`. Validation failures → `400 { error, field }`.
  - `GET /api/transfers/:id` — current transfer representation.
  - `GET /api/transfers/:id/events` — ordered event audit log `[{ seq, type, fromStatus, toStatus, actor, timestamp }]`.
- Worker: in-process async queue that processes `PENDING` transfers shortly (~300 ms) after creation; emits structured queue log lines for each transition.
- Reference field: required, non-empty; generated uniquely per test by fixtures. Duplicate references (if constrained) must return `409`, never leak another test's transfer.

## Out of Scope

- Belgian IBAN mod-97 checksum validation, IBAN formatting/whitespace normalization.
- Non-EUR currencies, non-BE IBANs, SEPA Instant vs standard rails.
- Transfers > €5,000 approval flow (see PAY-102).
- UI visual design specifics beyond accessible roles/labels/`data-testid`s required for testing.

## Definition of Done

- All AC-1…AC-7 automated at the appropriate layer with unique per-test data generated via fixtures.
- Every new/edited test passes `npx playwright test --repeat-each=3` with 0 retries needed and no skipped/fixme tests.
- Fee calculations are asserted against the ticket's reference table, never against observed app output.
- Any product defect is left failing and documented, not skipped or worked around.
