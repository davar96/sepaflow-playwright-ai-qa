import { db, getTransfer, insertEvent } from './db';

// Simulated broker latencies (ms): auto-settle ~250ms total, approval settle ~220ms.
const INITIAL_DELAY_MS = 150;
const SETTLE_DELAY_MS = 100;
const APPROVAL_PROCESS_DELAY_MS = 120;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function recordEvent(transferId: string, eventType: string, payload: Record<string, unknown>): void {
  insertEvent(transferId, eventType, payload);
  console.log(`[queue] ${eventType} transferId=${transferId} ${JSON.stringify(payload)}`);
}

const setStatus = (id: string, status: string) =>
  db.prepare('UPDATE transfers SET status = ? WHERE id = ?').run(status, id);

async function settleIfProcessing(transferId: string): Promise<void> {
  const transfer = getTransfer(transferId);
  if (!transfer || transfer.status !== 'PROCESSING') return;
  setStatus(transferId, 'SETTLED');
  recordEvent(transferId, 'transfer.settled', { from: 'PROCESSING', to: 'SETTLED', status: 'SETTLED', actor: 'worker' });
}

/** Worker flow for a new transfer (PENDING): auto-settle <= EUR 5,000, otherwise await approval. */
export async function processSubmittedTransfer(transferId: string): Promise<void> {
  await wait(INITIAL_DELAY_MS);
  const transfer = getTransfer(transferId);
  if (!transfer || transfer.status !== 'PENDING') return;

  if (transfer.amount_cents > 500_000) {
    setStatus(transferId, 'AWAITING_APPROVAL');
    recordEvent(transferId, 'transfer.awaiting_approval', {
      from: 'PENDING', to: 'AWAITING_APPROVAL', status: 'AWAITING_APPROVAL', actor: 'worker',
      amountCents: transfer.amount_cents, feeCents: transfer.fee_cents, totalCents: transfer.total_cents,
    });
    return;
  }

  setStatus(transferId, 'PROCESSING');
  recordEvent(transferId, 'transfer.processing', { from: 'PENDING', to: 'PROCESSING', status: 'PROCESSING', actor: 'worker' });
  await wait(SETTLE_DELAY_MS);
  await settleIfProcessing(transferId);
}

/** Worker flow after an approver approved a transfer (already PROCESSING). */
export async function processApprovedTransfer(transferId: string): Promise<void> {
  await wait(APPROVAL_PROCESS_DELAY_MS);
  const transfer = getTransfer(transferId);
  if (!transfer || transfer.status !== 'PROCESSING') return;
  recordEvent(transferId, 'transfer.processing', {
    to: 'PROCESSING', status: 'PROCESSING', actor: 'worker', approvedBy: transfer.approved_by,
  });
  await wait(SETTLE_DELAY_MS);
  await settleIfProcessing(transferId);
}
