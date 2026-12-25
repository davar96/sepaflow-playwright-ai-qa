# Defect Note — Transfer fee calculated as 2.5% instead of 0.25% (`BUG_MODE=fee-calculation`)

| Field | Value |
|---|---|
| **Status** | Open — product defect, tests intentionally left failing |
| **Tickets** | PAY-101 (BR-3, AC-1, AC-4); PAY-102 (fee/amount/total unchanged, AC-10) |
| **Suspected area** | `app/server.ts` → `calcFeeCents()` and `app/public/index.html` → `feeCentsFor()` |
| **Environment** | App running at `http://localhost:3000` with `BUG_MODE=fee-calculation` (confirmed `/api/health` → `"bugMode":"fee-calculation"`) |

## Summary

With `BUG_MODE=fee-calculation`, both the server and the UI fee preview use a rate of
**250 basis points (2.5%)** instead of the PAY-101 BR-3 rate of **25 basis points (0.25%)**.
All amounts at or above the €1.00 minimum fee threshold are charged 10× the specified fee,
and `total` is correspondingly 10× too high on the fee component. Amount/IBAN validation,
status flow, RBAC, and event auditing are unaffected.

Expected formula per PAY-101 BR-3:

```
feeCents = max(100, roundHalfUp(amountCents * 25 / 10000))
```

Observed implementation under `BUG_MODE=fee-calculation`:

```
rate = BUG_MODE === 'fee-calculation' ? 250 : 25
feeCents = max(100, floor((amountCents * rate + 5000) / 10000))
```

The €1.00 minimum fee still applies, so tiny amounts (€0.01, €10.00) below the 2.5% threshold
happen to return €1.00; every other amount diverges.

## Failing tests (12)

No test was modified, skipped, or weakened (AGENTS.md §5). All 12 failures are
`business-assertion-failure` per `npm run triage`.

### API — `tests/api/transfers.api.spec.ts`

| Test | Expected (PAY-101 BR-3) | Actual (bug) |
|---|---|---|
| `creates a valid transfer in PENDING with exact 0.25% fee` (€1,000.00) | `feeCents: 250`, `fee: 2.5`, `totalCents: 100250`, `total: 1002.5` | `feeCents: 2500`, `fee: 25`, `totalCents: 102500`, `total: 1025` |
| `applies the €1.00 minimum fee` (€400.00 case) | `feeCents: 100`, `fee: 1`, `totalCents: 40100` | `feeCents: 1000` |
| `rounds fees half-up to integer cents up to the €50,000 upper bound` (€1,002.00 case) | `feeCents: 251`, `totalCents: 100451` | `feeCents: 2505` (and all later cases 10×) |

### Integration — `tests/integration/settlement.integration.spec.ts`

| Test | Expected (PAY-101 / PAY-102) | Actual (bug) |
|---|---|---|
| `auto-settles a low-value transfer: submitted → processing → settled with exact SQLite rows` (€1,234.60) | `fee_cents: 309`, `total_cents: 123769` | `fee_cents: 3087`, `total_cents: 126547` |
| `auto-settles exactly €5,000.00 with fee_cents 1250` | `fee_cents: 1250`, `total_cents: 501250` | `fee_cents: 12500`, `total_cents: 512500` |
| `routes €5,000.01 to AWAITING_APPROVAL without auto-settling` | `feeCents: 1250`, `totalCents: 501251` | `feeCents: 12500`, `totalCents: 512501` |
| `approver approval completes PROCESSING → SETTLED with full SQLite audit trail` (€12,345.67) | `fee_cents: 3086`, `total_cents: 1237653` | `fee_cents: 30864`, `total_cents: 1265431` |
| `approver rejection persists REJECTED, mandatory reason, and audit trail in SQLite` (€6,000.00) | `fee_cents: 1500`, `total_cents: 601500` | `fee_cents: 15000`, `total_cents: 615000` |

### UI — `tests/ui/approval-edge-cases.spec.ts`

| Test | Expected (PAY-101 BR-3) | Actual (bug) |
|---|---|---|
| `€5,000.00 settles automatically without approver action` | `Fee €12.50 · Total €5012.50` | `Fee €125.00 · Total €5125.00` |
| `€5,000.01 stops at AWAITING_APPROVAL and exposes approver actions only` | `Fee €12.50 · Total €5012.51` | `Fee €125.00 · Total €5125.01` |

### UI — `tests/ui/sepaflow.e2e.spec.ts`

| Test | Expected (PAY-101 BR-3) | Actual (bug) |
|---|---|---|
| `submitter logs in, previews the live fee, submits a transfer, and sees it settle` (€1,002.00 preview) | `Fee €2.51 · Total €1004.51` | `Fee €25.05 · Total €1027.05` |
| `approver approves an AWAITING_APPROVAL transfer in the UI and sees it settle` (€9,000.00 row) | fee cell `€22.50` | fee cell `€225.00` |

## Reproduction

```bash
# App must be running with the defect mode active:
npm run app:bug   # BUG_MODE=fee-calculation tsx app/server.ts

# Run the suite and triage:
npm test
npm run triage

# Or run the failing specs directly:
npx playwright test tests/api/transfers.api.spec.ts tests/integration/settlement.integration.spec.ts tests/ui/approval-edge-cases.spec.ts tests/ui/sepaflow.e2e.spec.ts
```

Quick API probe (server running with `BUG_MODE=fee-calculation`): creating a €400.00 transfer returns
`feeCents: 1000` instead of `100`.

## Resolution

Fix the product in `app/` (out of scope for test-healing): remove the `BUG_MODE=fee-calculation`
rate override so `calcFeeCents` and the UI `feeCentsFor` use `rate = 25` (0.25%) with the existing
half-up integer-cent rounding and €1.00 minimum. After the fix, re-run
`npx playwright test --repeat-each=3` to verify 3/3 passes with 0 retries. Do not change the tests
or their expected values.
