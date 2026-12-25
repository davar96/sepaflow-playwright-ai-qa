import express, { type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, getTransfer, listEvents, listTransfers, resetDb, type QueueEventRow, type TransferRow } from './db';
import { processApprovedTransfer, processSubmittedTransfer, recordEvent, resetQueue } from './queue';

const PORT = Number(process.env.PORT ?? 3000);
const BUG_MODE = process.env.BUG_MODE ?? '';
const IBAN_RE = /^BE[0-9]{14}$/;

type Role = 'submitter' | 'approver';
interface Session { email: string; role: Role }

// Seeded demo accounts (password: "sepaflow").
const USERS: Array<Session & { password: string }> = [
  { email: 'submitter@sepaflow.be', role: 'submitter', password: 'sepaflow' },
  { email: 'approver@sepaflow.be', role: 'approver', password: 'sepaflow' },
];
const sessions = new Map<string, Session>();
const app = express();
app.use(express.json());

function fail(res: Response, status: number, error: string, message: string) {
  return res.status(status).json({ error, message });
}

function currentUser(req: Request): Session | undefined {
  const header = req.headers.authorization ?? '';
  return sessions.get(header.startsWith('Bearer ') ? header.slice(7).trim() : '');
}

function requireUser(req: Request, res: Response): Session | undefined {
  const user = currentUser(req);
  if (!user) fail(res, 401, 'unauthorized', 'Authentication required');
  return user;
}

/** Fee in integer cents, half-up rounding. 0.25%, min EUR 1.00. BUG_MODE=fee-calculation injects 2.5%. */
function calcFeeCents(amountCents: number): number {
  const rate = BUG_MODE === 'fee-calculation' ? 250 : 25;
  return Math.max(100, Math.floor((amountCents * rate + 5000) / 10000));
}

function parseAmountCents(raw: unknown): number | null {
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 50000) return null;
  const cents = Math.round(value * 100);
  if (Math.abs(cents - value * 100) > 1e-6) return null; // more than 2 decimals
  return cents > 0 && cents <= 5_000_000 ? cents : null;
}

const toTransfer = (row: TransferRow) => ({
  id: row.id, reference: row.reference, iban: row.iban, beneficiary: row.beneficiary,
  amount: row.amount_cents / 100, fee: row.fee_cents / 100, total: row.total_cents / 100,
  amountCents: row.amount_cents, feeCents: row.fee_cents, totalCents: row.total_cents,
  currency: 'EUR', status: row.status, createdBy: row.created_by, approvedBy: row.approved_by,
  rejectionReason: row.rejection_reason, createdAt: row.created_at,
});

const toEvent = (row: QueueEventRow) => ({
  id: row.id, transferId: row.transfer_id, eventType: row.event_type, event_type: row.event_type,
  payload: JSON.parse(row.payload_json) as Record<string, unknown>, payload_json: row.payload_json,
  createdAt: row.created_at, created_at: row.created_at,
});

/** Auth (role + no self-approval) first, then existence, then state — per PAY-102. */
function authorizeDecision(req: Request, res: Response, id: string) {
  const user = requireUser(req, res);
  if (!user) return null;
  const transfer = getTransfer(id);
  if (!transfer) { fail(res, 404, 'not_found', 'Transfer not found'); return null; }
  if (user.role !== 'approver' || user.email === transfer.created_by) {
    fail(res, 403, 'forbidden', 'Only a non-submitter approver can decide on a transfer');
    return null;
  }
  if (transfer.status !== 'AWAITING_APPROVAL') {
    fail(res, 409, 'invalid_state', `Transfer in status ${transfer.status} cannot be approved or rejected`);
    return null;
  }
  return { user, transfer };
}

// --- Auth & health ----------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'sepaflow', bugMode: BUG_MODE || null, time: new Date().toISOString() });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const user = USERS.find((u) => u.email === email && u.password === password);
  if (!user) return fail(res, 401, 'invalid_credentials', 'Invalid email or password');
  const token = randomUUID();
  sessions.set(token, { email: user.email, role: user.role });
  res.json({ token, user: { email: user.email, role: user.role } });
});

// --- Transfers --------------------------------------------------------------

app.post('/api/transfers', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (user.role !== 'submitter') return fail(res, 403, 'forbidden', 'Only submitter users can create transfers');

  const body = req.body ?? {};
  if (typeof body.iban !== 'string' || !IBAN_RE.test(body.iban)) {
    return fail(res, 400, 'invalid_iban', 'IBAN must be BE followed by 14 digits');
  }
  const amountCents = parseAmountCents(body.amount);
  if (amountCents === null) {
    return fail(res, 400, 'invalid_amount', 'Amount must be greater than 0 and at most 50,000.00 EUR');
  }

  const reference = typeof body.reference === 'string' && body.reference.trim()
    ? body.reference.trim()
    : `REF-${randomUUID().slice(0, 8).toUpperCase()}`;
  const beneficiary = typeof body.beneficiary === 'string' ? body.beneficiary.trim() : '';
  const feeCents = calcFeeCents(amountCents);
  const id = randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO transfers (id, reference, iban, beneficiary, amount_cents, fee_cents, total_cents,
       status, created_by, approved_by, rejection_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, NULL, NULL, ?)`,
  ).run(id, reference, body.iban, beneficiary, amountCents, feeCents, amountCents + feeCents, user.email, now);

  recordEvent(id, 'transfer.submitted', {
    from: null, to: 'PENDING', status: 'PENDING', actor: user.email,
    reference, iban: body.iban, beneficiary, amountCents, feeCents, totalCents: amountCents + feeCents,
  });
  void processSubmittedTransfer(id);
  res.status(201).json(toTransfer(getTransfer(id)!));
});

app.get('/api/transfers', (req, res) => {
  if (!requireUser(req, res)) return;
  res.json(listTransfers().map(toTransfer));
});

app.get('/api/transfers/:id', (req, res) => {
  if (!requireUser(req, res)) return;
  const transfer = getTransfer(req.params.id as string);
  if (!transfer) return fail(res, 404, 'not_found', 'Transfer not found');
  res.json(toTransfer(transfer));
});

app.post('/api/transfers/:id/approve', (req, res) => {
  const ctx = authorizeDecision(req, res, req.params.id as string);
  if (!ctx) return;
  const { user, transfer } = ctx;
  db.prepare("UPDATE transfers SET status = 'PROCESSING', approved_by = ? WHERE id = ?").run(user.email, transfer.id);
  recordEvent(transfer.id, 'transfer.approved', {
    from: 'AWAITING_APPROVAL', to: 'PROCESSING', status: 'PROCESSING', actor: user.email,
  });
  void processApprovedTransfer(transfer.id);
  res.json(toTransfer(getTransfer(transfer.id)!));
});

app.post('/api/transfers/:id/reject', (req, res) => {
  const ctx = authorizeDecision(req, res, req.params.id as string);
  if (!ctx) return;
  const { user, transfer } = ctx;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!reason) return fail(res, 400, 'invalid_reason', 'A rejection reason is required');
  db.prepare("UPDATE transfers SET status = 'REJECTED', approved_by = ?, rejection_reason = ? WHERE id = ?")
    .run(user.email, reason, transfer.id);
  recordEvent(transfer.id, 'transfer.rejected', {
    from: 'AWAITING_APPROVAL', to: 'REJECTED', status: 'REJECTED', actor: user.email, reason,
  });
  res.json(toTransfer(getTransfer(transfer.id)!));
});

app.get('/api/queue/events/:transferId', (req, res) => {
  if (!requireUser(req, res)) return;
  res.json(listEvents(req.params.transferId as string).map(toEvent));
});

// --- Test helper ------------------------------------------------------------

if (process.env.NODE_ENV !== 'production') {
  app.post('/api/test/reset', (_req, res) => {
    resetQueue();
    resetDb();
    res.json({ ok: true });
  });
}

// --- UI ---------------------------------------------------------------------

const htmlTemplate = readFileSync(join(__dirname, 'public', 'index.html'), 'utf8');

app.get(['/', '/index.html'], (_req, res) => {
  const drift = BUG_MODE === 'locator-drift';
  const html = htmlTemplate
    .replaceAll('{{SUBMIT_TESTID}}', drift ? 'create-transfer-submit' : 'transfer-submit')
    .replaceAll('{{SUBMIT_LABEL}}', drift ? 'Send SEPA Transfer' : 'Submit SEPA Transfer')
    .replaceAll('{{BUG_MODE}}', BUG_MODE === 'fee-calculation' || drift ? BUG_MODE : '');
  res.type('html').send(html);
});

app.use('/api', (_req, res) => fail(res, 404, 'not_found', 'Unknown API route'));

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError) return fail(res, 400, 'invalid_json', 'Malformed JSON body');
  console.error(err);
  return fail(res, 500, 'internal_error', 'Unexpected server error');
});

app.listen(PORT, () => {
  console.log(`SEPAFlow app listening on http://localhost:${PORT}${BUG_MODE ? ` (BUG_MODE=${BUG_MODE})` : ''}`);
});
