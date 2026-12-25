import { test, expect } from '../fixtures';
import { ApprovalPage } from '../pages/ApprovalPage';
import { TransferPage } from '../pages/TransferPage';

test.describe('PAY-102 approval edge cases', () => {
  test('€5,000.00 settles automatically without approver action', async ({ submitterPage, approverPage, data }) => {
    const input = data.createTransferData({ amount: 5000 });

    const transfer = new TransferPage(submitterPage);
    await transfer.fillForm(input);
    await expect(transfer.feePreview).toHaveText('Fee €12.50 · Total €5012.50');
    await transfer.submit();

    await expect(transfer.successMessage).toBeVisible();
    await expect(transfer.successMessage).toContainText(input.reference);
    await expect(transfer.successMessage).toContainText('PENDING');

    await expect(transfer.statusBadgeFor(input.reference)).toHaveText('SETTLED', { timeout: 5_000 });
    await expect(transfer.amountCellFor(input.reference)).toHaveText('€5000.00');
    await expect(transfer.feeCellFor(input.reference)).toHaveText('€12.50');
    await expect(transfer.totalCellFor(input.reference)).toHaveText('€5012.50');

    const approval = new ApprovalPage(approverPage);
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('SETTLED', { timeout: 5_000 });
    await expect(approval.approveButtonFor(input.reference)).toHaveCount(0);
    await expect(approval.rejectButtonFor(input.reference)).toHaveCount(0);
  });

  test('€5,000.01 stops at AWAITING_APPROVAL and exposes approver actions only', async ({ submitterPage, approverPage, data }) => {
    const input = data.createTransferData({ amount: 5000.01 });

    const transfer = new TransferPage(submitterPage);
    await transfer.fillForm(input);
    await expect(transfer.feePreview).toHaveText('Fee €12.50 · Total €5012.51');
    await transfer.submit();

    await expect(transfer.successMessage).toBeVisible();
    await expect(transfer.successMessage).toContainText(input.reference);

    await expect(transfer.statusBadgeFor(input.reference)).toHaveText('AWAITING_APPROVAL', { timeout: 5_000 });
    await expect(transfer.amountCellFor(input.reference)).toHaveText('€5000.01');
    await expect(transfer.feeCellFor(input.reference)).toHaveText('€12.50');
    await expect(transfer.totalCellFor(input.reference)).toHaveText('€5012.51');
    const submitterRow = transfer.rowForReference(input.reference);
    await expect(submitterRow.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    await expect(submitterRow.getByRole('button', { name: 'Reject', exact: true })).toHaveCount(0);

    const approval = new ApprovalPage(approverPage);
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('AWAITING_APPROVAL', { timeout: 5_000 });
    await expect(approval.approveButtonFor(input.reference)).toBeVisible();
    await expect(approval.rejectButtonFor(input.reference)).toBeVisible();
  });

  test('rejecting with a whitespace-only reason is blocked and leaves the transfer awaiting approval', async ({ approverPage, submitterApi, data }) => {
    const input = data.createTransferData({ amount: 6500 });
    const created = await submitterApi.createTransfer(input);
    expect(created.status).toBe(201);
    const id = created.body.id;

    const approval = new ApprovalPage(approverPage);
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('AWAITING_APPROVAL', { timeout: 5_000 });

    await approval.openRejectDialog(input.reference);
    await expect(approval.rejectDialog).toBeVisible();
    await approval.fillRejectReason('   ');
    await approval.confirmReject();

    await expect(approval.rejectError).toBeVisible();
    await expect(approval.rejectError).toHaveText('A rejection reason is required');
    await expect(approval.rejectDialog).toBeVisible();

    const duringAttempt = await submitterApi.getTransfer(id);
    expect(duringAttempt.body).toMatchObject({
      status: 'AWAITING_APPROVAL',
      approvedBy: null,
      rejectionReason: null,
    });
    const eventsDuringAttempt = await submitterApi.getQueueEvents(id);
    expect(eventsDuringAttempt.body.map((event) => event.eventType)).toEqual([
      'transfer.submitted',
      'transfer.awaiting_approval',
    ]);

    await approval.cancelReject();
    await expect(approval.rejectDialog).toBeHidden();
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('AWAITING_APPROVAL');
    await expect(approval.approveButtonFor(input.reference)).toBeVisible();
    await expect(approval.rejectButtonFor(input.reference)).toBeVisible();
    await expect(approval.rejectionReasonFor(input.reference)).toHaveCount(0);

    const eventsAfterCancel = await submitterApi.getQueueEvents(id);
    expect(eventsAfterCancel.body.map((event) => event.eventType)).toEqual([
      'transfer.submitted',
      'transfer.awaiting_approval',
    ]);
  });
});
