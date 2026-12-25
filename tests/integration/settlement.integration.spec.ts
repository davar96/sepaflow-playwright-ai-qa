import {
  test,
  expect,
  ACCOUNTS,
  type ApiClient,
  type DbHelper,
  type TransferDbRow,
  type TransferStatus,
} from '../fixtures';

const POLL = { timeout: 3_000, intervals: [50, 100, 150] };

async function expectStatus(api: ApiClient, id: string, status: TransferStatus): Promise<void> {
  await expect
    .poll(async () => (await api.getTransfer(id)).body.status, POLL)
    .toBe(status);
}

async function expectEventTypes(api: ApiClient, id: string, expected: string[]): Promise<void> {
  await expect
    .poll(async () => (await api.getQueueEvents(id)).body.map((event) => event.eventType), POLL)
    .toEqual(expected);
}

function requireRow(db: DbHelper, id: string): TransferDbRow {
  const row = db.getTransfer(id);
  if (!row) throw new Error(`Transfer ${id} was not persisted in SQLite`);
  return row;
}

test.describe('Async settlement and approval audit trail', () => {
  test('auto-settles a low-value transfer: submitted → processing → settled with exact SQLite rows', async ({ submitterApi, data, db }) => {
    const input = data.createTransferData({ amount: 1234.6 });
    const created = await submitterApi.createTransfer(input);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id;

    await expectStatus(submitterApi, id, 'SETTLED');

    const expectedEvents = ['transfer.submitted', 'transfer.processing', 'transfer.settled'];
    await expectEventTypes(submitterApi, id, expectedEvents);

    const row = requireRow(db, id);
    expect(row).toMatchObject({
      id,
      reference: input.reference,
      iban: input.iban,
      beneficiary: input.beneficiary,
      amount_cents: 123460,
      fee_cents: 309,
      total_cents: 123769,
      status: 'SETTLED',
      created_by: ACCOUNTS.submitter.email,
      approved_by: null,
      rejection_reason: null,
    });

    const dbEvents = db.getQueueEvents(id);
    expect(dbEvents).toHaveLength(3);
    expect(dbEvents.map((event) => event.event_type)).toEqual(expectedEvents);
    expect(dbEvents.map((event) => event.id)).toEqual([...dbEvents.map((event) => event.id)].sort((a, b) => a - b));
    expect(JSON.parse(dbEvents[1].payload_json)).toMatchObject({ from: 'PENDING', to: 'PROCESSING', actor: 'worker' });
    expect(JSON.parse(dbEvents[2].payload_json)).toMatchObject({ from: 'PROCESSING', to: 'SETTLED', actor: 'worker' });
  });

  test('auto-settles exactly €5,000.00 with fee_cents 1250', async ({ submitterApi, data, db }) => {
    const created = await submitterApi.createTransfer(data.createTransferData({ amount: 5000 }));
    expect(created.status).toBe(201);
    const id = created.body.id;

    await expectStatus(submitterApi, id, 'SETTLED');
    await expectEventTypes(submitterApi, id, ['transfer.submitted', 'transfer.processing', 'transfer.settled']);

    expect(requireRow(db, id)).toMatchObject({
      amount_cents: 500000,
      fee_cents: 1250,
      total_cents: 501250,
      status: 'SETTLED',
      approved_by: null,
      rejection_reason: null,
    });
    expect(db.getQueueEvents(id)).toHaveLength(3);
  });

  test('routes €5,000.01 to AWAITING_APPROVAL without auto-settling', async ({ submitterApi, data, db }) => {
    const created = await submitterApi.createTransfer(data.createTransferData({ amount: 5000.01 }));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ amountCents: 500001, feeCents: 1250, totalCents: 501251 });
    const id = created.body.id;

    await expectStatus(submitterApi, id, 'AWAITING_APPROVAL');
    const expectedEvents = ['transfer.submitted', 'transfer.awaiting_approval'];
    await expectEventTypes(submitterApi, id, expectedEvents);

    expect(requireRow(db, id)).toMatchObject({
      amount_cents: 500001,
      fee_cents: 1250,
      total_cents: 501251,
      status: 'AWAITING_APPROVAL',
      approved_by: null,
      rejection_reason: null,
    });
    expect(db.getQueueEvents(id).map((event) => event.event_type)).toEqual(expectedEvents);
  });

  test('approver approval completes PROCESSING → SETTLED with full SQLite audit trail', async ({ submitterApi, approverApi, data, db }) => {
    const created = await submitterApi.createTransfer(data.createTransferData({ amount: 12345.67 }));
    expect(created.status).toBe(201);
    const id = created.body.id;
    await expectStatus(submitterApi, id, 'AWAITING_APPROVAL');

    const approved = await approverApi.approve(id);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body).toMatchObject({
      status: 'PROCESSING',
      approvedBy: ACCOUNTS.approver.email,
      rejectionReason: null,
    });

    await expectStatus(submitterApi, id, 'SETTLED');
    const expectedEvents = [
      'transfer.submitted',
      'transfer.awaiting_approval',
      'transfer.approved',
      'transfer.processing',
      'transfer.settled',
    ];
    await expectEventTypes(submitterApi, id, expectedEvents);

    expect(requireRow(db, id)).toMatchObject({
      amount_cents: 1234567,
      fee_cents: 3086,
      total_cents: 1237653,
      status: 'SETTLED',
      approved_by: ACCOUNTS.approver.email,
      rejection_reason: null,
    });

    const dbEvents = db.getQueueEvents(id);
    expect(dbEvents.map((event) => event.event_type)).toEqual(expectedEvents);
    expect(JSON.parse(dbEvents[2].payload_json)).toMatchObject({
      actor: ACCOUNTS.approver.email,
      from: 'AWAITING_APPROVAL',
      to: 'PROCESSING',
    });
    expect(JSON.parse(dbEvents[3].payload_json)).toMatchObject({ actor: 'worker', status: 'PROCESSING' });

    const replay = await approverApi.approve(id);
    expect(replay.status).toBe(409);
    expect(db.getQueueEvents(id)).toHaveLength(5);
  });

  test('approver rejection persists REJECTED, mandatory reason, and audit trail in SQLite', async ({ submitterApi, approverApi, data, db }) => {
    const input = data.createTransferData({ amount: 6000 });
    const created = await submitterApi.createTransfer(input);
    expect(created.status).toBe(201);
    const id = created.body.id;
    await expectStatus(submitterApi, id, 'AWAITING_APPROVAL');

    const reason = `Sanctions match on ${input.reference}`;
    const rejected = await approverApi.reject(id, reason);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      approvedBy: ACCOUNTS.approver.email,
      rejectionReason: reason,
    });

    const expectedEvents = ['transfer.submitted', 'transfer.awaiting_approval', 'transfer.rejected'];
    await expectEventTypes(submitterApi, id, expectedEvents);

    expect(requireRow(db, id)).toMatchObject({
      amount_cents: 600000,
      fee_cents: 1500,
      total_cents: 601500,
      status: 'REJECTED',
      approved_by: ACCOUNTS.approver.email,
      rejection_reason: reason,
    });

    const dbEvents = db.getQueueEvents(id);
    expect(dbEvents.map((event) => event.event_type)).toEqual(expectedEvents);
    expect(JSON.parse(dbEvents[2].payload_json)).toMatchObject({
      actor: ACCOUNTS.approver.email,
      reason,
      from: 'AWAITING_APPROVAL',
      to: 'REJECTED',
    });

    expect((await approverApi.approve(id)).status).toBe(409);
    expect((await approverApi.reject(id, 'Second attempt')).status).toBe(409);
    expect(db.getQueueEvents(id)).toHaveLength(3);
  });

  test('rejecting without a non-blank reason returns 400 and leaves state and events untouched', async ({ submitterApi, approverApi, data, db }) => {
    const created = await submitterApi.createTransfer(data.createTransferData({ amount: 8000 }));
    expect(created.status).toBe(201);
    const id = created.body.id;
    await expectStatus(submitterApi, id, 'AWAITING_APPROVAL');

    for (const reason of [undefined, '', '   ']) {
      const res = await approverApi.reject(id, reason);
      expect(res.status, `reason=${JSON.stringify(reason)}`).toBe(400);
      expect(res.body.error).toBe('invalid_reason');
    }

    expect((await submitterApi.getTransfer(id)).body).toMatchObject({
      status: 'AWAITING_APPROVAL',
      approvedBy: null,
      rejectionReason: null,
    });
    expect(requireRow(db, id)).toMatchObject({
      status: 'AWAITING_APPROVAL',
      approved_by: null,
      rejection_reason: null,
    });
    expect(db.getQueueEvents(id).map((event) => event.event_type)).toEqual([
      'transfer.submitted',
      'transfer.awaiting_approval',
    ]);
  });
});
