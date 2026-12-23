# PAY-102 — Approval workflow for transfers over €5,000

| Field | Value |
|---|---|
| **Key** | PAY-102 |
| **Type** | Story |
| **Priority** | High |
| **Status** | To Do |
| **Component** | SEPAFlow app (`app/`) |
| **Labels** | `approvals`, `limits`, `rbac`, `audit-log`, `sqlite` |
| **Related** | PAY-101 (transfer creation, fees, auto-settlement ≤ €5,000); builds on PAY-101 |

## Summary

As an **approver** user, I want transfers above €5,000 to require an explicit approve or reject decision — with submitters blocked from approving and every decision persisted in SQLite with a full event audit log — so that high-value payments are controlled and traceable.

## Description

Transfers created per PAY-101 with amount **> €5,000.00** are not auto-settled. They enter `AWAITING_APPROVAL` and wait for a decision by an **approver** user:

- An **approver** can **approve**, moving the transfer `AWAITING_APPROVAL → PROCESSING → SETTLED` (the async worker completes settlement within ~300 ms).
- An **approver** can **reject**, moving the transfer `AWAITING_APPROVAL → REJECTED` directly, with a **mandatory reason**.
- The **submitter** cannot approve (nor reject) — HTTP `403 Forbidden`.
- Transfers, roles, rejection reasons, and every state transition/event are persisted in SQLite, forming a complete ordered audit log.

## Business Rules

### BR-1 — Approval threshold and entry state

- Threshold is strictly **> €5,000.00**; €5,000.00 and below remain auto-settled by PAY-101.
- A transfer created with amount > €5,000.00 starts `PENDING` (PAY-101) and the worker routes it to `AWAITING_APPROVAL` (`transfer.awaiting_approval` event) within ~300 ms.
- While in `AWAITING_APPROVAL`, the worker MUST NOT move the transfer to `PROCESSING` or `SETTLED`; it stays pending until an approver decision.
- Amount validation, IBAN validation, and fee rules from PAY-101 still apply unchanged (e.g. €12,345.67 → fee €30.86, total €12,376.53).

### BR-2 — Authorization (RBAC)

- Two roles exist: `submitter` and `approver`. Users act as a single role per request/session.
- Only an `approver` may call approve or reject.
- The **submitter** calling approve or reject on a transfer MUST receive HTTP `403 Forbidden`. No status change and no approval/rejection event is recorded.
- Self-approval is forbidden: the acting approver must not be the transfer's submitter; otherwise `403 Forbidden`.
- Unauthenticated requests → `401 Unauthorized` (or `403` if no actor is resolvable; must never succeed).
- Authorization is checked **before** state validation: a submitter attempting to approve a non-`AWAITING_APPROVAL` transfer still receives `403`, not `409`.

### BR-3 — Approve flow

- Approver calls approve on a transfer in `AWAITING_APPROVAL`:
  - Records `transfer.approved` event (actor = approver, `AWAITING_APPROVAL → PROCESSING`), sets status `PROCESSING`.
  - The async worker then transitions `PROCESSING → SETTLED` within ~300 ms, recording `transfer.settled`.
  - Final status is `SETTLED`. Fee/amount/total are unchanged.
- Approving a transfer in any status other than `AWAITING_APPROVAL` (e.g. `PENDING`, `PROCESSING`, `SETTLED`, `REJECTED`) → HTTP `409 Conflict`, no state change, no new event.
- A `SETTLED` or `REJECTED` transfer is terminal; it MUST NOT transition again.

### BR-4 — Reject flow

- Approver calls reject on a transfer in `AWAITING_APPROVAL` with body `{ "reason": "<text>" }`:
  - `reason` is mandatory: missing, empty, or whitespace-only → HTTP `400 Bad Request`, no state change, no event.
  - On success: status becomes `REJECTED` directly (no `PROCESSING`), `transfer.rejected` event is recorded with actor = approver, `AWAITING_APPROVAL → REJECTED`, and the reason (trimmed or preserved as submitted — at minimum non-empty and returned verbatim in reads). Rejection reason is persisted on the transfer and in the event log.
  - Rejected transfers never enter `PROCESSING` or `SETTLED`.
- Rejecting a transfer in any status other than `AWAITING_APPROVAL` → HTTP `409 Conflict`, no state change, no new event.

### BR-5 — SQLite persistence

- Transfers (including `id`, IBAN, amount cents, fee cents, total, reference, status, submitter, approver, rejection reason, timestamps) are stored in SQLite.
- All state and the audit log survive an app restart: after restart, reading the transfer returns the same status/approver/reason and the same event history.
- Rejected/approved/settled transfers are not lost or reset to `PENDING` on restart, and the worker does not re-process terminal transfers.

### BR-6 — Full event audit log

- Every state change appends an immutable, ordered event (monotonic `seq`): `transfer.created`, `transfer.awaiting_approval`, and one terminal path:
  - Approved: `transfer.approved` → `transfer.processing` → `transfer.settled`.
  - Rejected: `transfer.rejected`.
- Each event contains at least: `seq`, `transferId`, `type`, `fromStatus`, `toStatus`, `actor` (user ID + role, or `system` for worker transitions), `reason` (required on `transfer.rejected`), and `timestamp`.
- Events are append-only and returned in `seq` order via API; no gaps or duplicates for a single transition.
- Forbidden (`403`) and invalid-transition (`409`) attempts MUST NOT append events.
- Worker queue events for approvals (`approved`, `processing`, `settled`, `rejected`) are also logged as structured queue log lines (e.g. `[queue] transfer.approved transferId=...`).

## Acceptance Criteria

- **AC-1** Given a transfer of €5,000.00, when created, then it auto-settles via PAY-101. Given a transfer of €5,000.01 (or higher, up to €50,000.00), when created, then within ~300 ms it is in `AWAITING_APPROVAL`, and it remains there (not `PROCESSING`/`SETTLED`) while awaiting a decision.
- **AC-2** Given a transfer in `AWAITING_APPROVAL` owned by submitter S, when S calls approve, then HTTP `403 Forbidden` is returned, status stays `AWAITING_APPROVAL`, and no `transfer.approved` event is appended.
- **AC-3** Given a transfer in `AWAITING_APPROVAL`, when an approver (not the submitter) calls approve, then the status becomes `PROCESSING` and within ~300 ms `SETTLED`, with events `transfer.approved` → `transfer.processing` → `transfer.settled` in order with the approver as actor for `approved`.
- **AC-4** Given a transfer in `AWAITING_APPROVAL`, when an approver calls reject with a non-empty reason, then the transfer becomes `REJECTED` immediately, the reason and approver are persisted and returned, a `transfer.rejected` event includes the reason and actor, and the transfer never enters `PROCESSING`/`SETTLED`.
- **AC-5** Given a transfer in `AWAITING_APPROVAL`, when an approver calls reject with a missing, empty, or whitespace-only reason, then HTTP `400` is returned, status stays `AWAITING_APPROVAL`, and no event is appended.
- **AC-6** Given a transfer in `AWAITING_APPROVAL`, when the submitter calls reject, then HTTP `403 Forbidden` is returned with no state change and no event.
- **AC-7** Given a transfer in `SETTLED`, `REJECTED`, or `PROCESSING` (or `PENDING`), when an approver calls approve or reject, then HTTP `409 Conflict` is returned, no state change occurs, and no event is appended.
- **AC-8** Given a transfer created, approved-to-settled, or rejected, when the full event history is fetched, then it is ordered by `seq` with no gaps, matches the BR-6 type sequence exactly, and includes actor, timestamps, and rejection reason where applicable.
- **AC-9** Given an approved-settled or rejected transfer, when the app process restarts, then the transfer status, approver, rejection reason, and full event audit log are still returned identically from SQLite.
- **AC-10** Given a transfer in `AWAITING_APPROVAL`, when an approver approves/rejects it, then the worker emits matching structured queue log lines; fee/amount/total values remain unchanged from creation.

## Test Scenarios (for QA automation)

| Layer | Scenario |
|---|---|
| API (`tests/api/`) | Boundary: €5,000.00 settles, €5,000.01 enters AWAITING_APPROVAL and stays there (AC-1) |
| API (`tests/api/`) | Submitter approve → 403; submitter reject → 403; no event appended (AC-2, AC-6) |
| API (`tests/api/`) | Approver approve → PROCESSING → SETTLED with ordered events and unchanged fee/total (AC-3, AC-10) |
| API (`tests/api/`) | Approver reject with reason → REJECTED, reason persisted, `transfer.rejected` event includes reason (AC-4) |
| API (`tests/api/`) | Reject with missing / `""` / `"   "` reason → 400, status unchanged, no event (AC-5) |
| API (`tests/api/`) | Approve/reject on SETTLED, REJECTED, PROCESSING, PENDING → 409, no event (AC-7) |
| API (`tests/api/`) | Submitter on non-AWAITING_APPROVAL → 403 (auth checked before state) (BR-2) |
| Integration (`tests/integration/`) | Full audit log ordering/completeness for approved vs rejected paths (AC-8) |
| Integration (`tests/integration/`) | Restart persistence of transfers + event audit log in SQLite (AC-9) |
| UI (`tests/ui/`) | Approver approves an AWAITING_APPROVAL transfer in the UI; sees PROCESSING → SETTLED (AC-3) |
| UI (`tests/ui/`) | Approver rejects with reason and sees REJECTED + reason; empty reason blocked (AC-4, AC-5) |
| UI (`tests/ui/`) | Submitter sees no usable approve/reject action, and direct attempt yields Forbidden feedback (AC-2) |

Use `expect.poll()` for `PENDING → AWAITING_APPROVAL` and `PROCESSING → SETTLED`; never use fixed sleeps. Every test creates its own unique transfer (unique IBAN/reference) via fixtures.

## Technical Notes (reference contract)

- Suggested endpoints (all return JSON):
  - `POST /api/transfers/:id/approve` — approver only → `200` with updated transfer (status `PROCESSING` or `SETTLED`); `403` non-approver/submitter; `409` invalid state; `404` unknown id.
  - `POST /api/transfers/:id/reject` — approver only, body `{ "reason": "..." }` → `200` with updated transfer (`status: "REJECTED"`, `rejectionReason`); `400` missing/blank reason; `403` non-approver/submitter; `409` invalid state; `404` unknown id.
  - `GET /api/transfers/:id` — includes `status`, `amount`, `fee`, `total`, `submitter`, `approver`, `rejectionReason`, timestamps.
  - `GET /api/transfers/:id/events` — ordered by `seq`: `[{ seq, transferId, type, fromStatus, toStatus, actor: { id, role } | "system", reason?, timestamp }]`.
- Actor resolution: requests carry the acting seeded user (e.g. auth header/session mapped to a user with role `submitter` or `approver`). Tests use fixtures to act as each role; fixtures must not share mutable state across tests.
- SQLite tables: `transfers` and append-only `transfer_events` (unique `(transfer_id, seq)`); reject reason stored on both the transfer and the `transfer.rejected` event. Use a transaction so status update + event insert are atomic.
- Error body convention: `{ "error": "<code>", "message": "<human readable>" }`.
- Worker: same async queue as PAY-101; on `approved` it enqueues processing so `PROCESSING → SETTLED` completes within ~300 ms; on `rejected` it performs no further processing.

## Out of Scope

- Multi-level or threshold-based approval chains, delegated approvers, approval expiry/timeouts.
- Editing or cancelling a transfer after creation.
- User management, registration, password reset, SSO/OIDC.
- Notifications (email/webhooks) on approval/rejection.

## Definition of Done

- All AC-1…AC-10 automated at the appropriate layer with unique per-test data generated via fixtures; role-specific fixtures for submitter/approver.
- Every new/edited test passes `npx playwright test --repeat-each=3` with 0 retries needed and no skipped/fixme tests.
- Expected statuses, fees, totals, and audit sequences are asserted from this ticket — never adjusted to match observed app output.
- Any product defect is left failing and documented, not skipped or worked around.
