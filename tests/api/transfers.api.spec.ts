import { test, expect, ACCOUNTS } from '../fixtures';

const POLL = { timeout: 3_000, intervals: [50, 100, 150] };

test.describe('SEPA transfers API', () => {
  test('creates a valid transfer in PENDING with exact 0.25% fee', async ({ submitterApi, data }) => {
    const input = data.createTransferData({ amount: 1000 });
    expect(input.iban).toMatch(/^BE[0-9]{14}$/);

    const created = await submitterApi.createTransfer(input);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({
      reference: input.reference,
      iban: input.iban,
      beneficiary: input.beneficiary,
      amount: 1000,
      fee: 2.5,
      total: 1002.5,
      amountCents: 100000,
      feeCents: 250,
      totalCents: 100250,
      currency: 'EUR',
      status: 'PENDING',
      createdBy: ACCOUNTS.submitter.email,
      approvedBy: null,
      rejectionReason: null,
    });
    expect(created.body.id).toBeTruthy();

    const fetched = await submitterApi.getTransfer(created.body.id);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toMatchObject({
      id: created.body.id,
      reference: input.reference,
      iban: input.iban,
      feeCents: 250,
      totalCents: 100250,
    });
  });

  test('applies the €1.00 minimum fee', async ({ submitterApi, data }) => {
    for (const amount of [0.01, 10, 400]) {
      const input = data.createTransferData({ amount });
      const res = await submitterApi.createTransfer(input);
      expect(res.status, `amount=€${amount}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.feeCents, `feeCents for €${amount}`).toBe(100);
      expect(res.body.fee, `fee for €${amount}`).toBe(1);
      expect(res.body.totalCents, `totalCents for €${amount}`).toBe(Math.round(amount * 100) + 100);
      expect(res.body.total, `total for €${amount}`).toBe(Number((amount + 1).toFixed(2)));
    }
  });

  test('rounds fees half-up to integer cents up to the €50,000 upper bound', async ({ submitterApi, data }) => {
    const cases = [
      { amount: 1002, feeCents: 251, totalCents: 100451 },
      { amount: 1234.6, feeCents: 309, totalCents: 123769 },
      { amount: 12345.67, feeCents: 3086, totalCents: 1237653 },
      { amount: 50000, feeCents: 12500, totalCents: 5012500 },
    ];

    for (const { amount, feeCents, totalCents } of cases) {
      const res = await submitterApi.createTransfer(data.createTransferData({ amount }));
      expect(res.status, `amount=€${amount}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.amountCents, `amountCents for €${amount}`).toBe(Math.round(amount * 100));
      expect(res.body.feeCents, `feeCents for €${amount}`).toBe(feeCents);
      expect(res.body.totalCents, `totalCents for €${amount}`).toBe(totalCents);
    }
  });

  test('rejects invalid IBANs with 400 and persists nothing', async ({ submitterApi, data, db }) => {
    const invalidIbans = [
      'BE6853900754703', // 13 digits
      'BE685390075470345', // 15 digits
      'BE6853900754703A', // non-digit
      'NL91ABNA0417164300', // non-BE
      'BE68 5390 0754 7034', // spaces
      'be68539007547034', // lowercase
      '', // empty
    ];

    for (const iban of invalidIbans) {
      const input = data.createTransferData({ iban });
      const res = await submitterApi.createTransfer(input);
      expect(res.status, `iban=${JSON.stringify(iban)}`).toBe(400);
      expect(res.body.error).toBe('invalid_iban');
      expect(db.getTransferByReference(input.reference), `persisted iban=${JSON.stringify(iban)}`).toBeUndefined();
    }
  });

  test('rejects invalid amounts with 400 and persists nothing', async ({ submitterApi, data, db }) => {
    const invalidAmounts: Array<number | string> = [0, -10, 50000.01, 'abc'];
    for (const amount of invalidAmounts) {
      const input = data.createTransferData({ amount });
      const res = await submitterApi.createTransfer(input);
      expect(res.status, `amount=${JSON.stringify(amount)}`).toBe(400);
      expect(res.body.error).toBe('invalid_amount');
      expect(db.getTransferByReference(input.reference)).toBeUndefined();
    }

    const missingAmount = { ...data.createTransferData(), amount: undefined as unknown as number };
    const res = await submitterApi.createTransfer(missingAmount);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_amount');
    expect(db.getTransferByReference(missingAmount.reference)).toBeUndefined();
  });

  test('returns 403 when the submitter tries to approve or reject a transfer awaiting approval', async ({ submitterApi, data, db }) => {
    const created = await submitterApi.createTransfer(data.createTransferData({ amount: 7500 }));
    expect(created.status).toBe(201);
    const id = created.body.id;

    await expect.poll(async () => (await submitterApi.getTransfer(id)).body.status, POLL).toBe('AWAITING_APPROVAL');

    const approveRes = await submitterApi.approve(id);
    expect(approveRes.status).toBe(403);
    expect(approveRes.body.error).toBe('forbidden');

    const rejectRes = await submitterApi.reject(id, 'Submitter must not reject');
    expect(rejectRes.status).toBe(403);
    expect(rejectRes.body.error).toBe('forbidden');

    const after = await submitterApi.getTransfer(id);
    expect(after.body.status).toBe('AWAITING_APPROVAL');
    expect(after.body.approvedBy).toBeNull();
    expect(after.body.rejectionReason).toBeNull();

    const expectedEvents = ['transfer.submitted', 'transfer.awaiting_approval'];
    const events = await submitterApi.getQueueEvents(id);
    expect(events.body.map((event) => event.eventType)).toEqual(expectedEvents);
    expect(db.getQueueEvents(id).map((event) => event.event_type)).toEqual(expectedEvents);
  });

  test('returns 409 when an approver acts on a transfer that is not awaiting approval', async ({ submitterApi, approverApi, data }) => {
    const created = await submitterApi.createTransfer(data.createTransferData({ amount: 120 }));
    expect(created.status).toBe(201);
    const id = created.body.id;

    await expect.poll(async () => (await submitterApi.getTransfer(id)).body.status, POLL).toBe('SETTLED');

    const approveRes = await approverApi.approve(id);
    expect(approveRes.status).toBe(409);
    expect(approveRes.body.error).toBe('invalid_state');

    const rejectRes = await approverApi.reject(id, 'Too late to reject');
    expect(rejectRes.status).toBe(409);
    expect(rejectRes.body.error).toBe('invalid_state');

    const events = await submitterApi.getQueueEvents(id);
    expect(events.body.map((event) => event.eventType)).toEqual([
      'transfer.submitted',
      'transfer.processing',
      'transfer.settled',
    ]);
  });
});
