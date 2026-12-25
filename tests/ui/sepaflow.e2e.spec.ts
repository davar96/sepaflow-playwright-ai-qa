import { test, expect, ACCOUNTS } from '../fixtures';
import { ApprovalPage } from '../pages/ApprovalPage';
import { LoginPage } from '../pages/LoginPage';
import { TransferPage } from '../pages/TransferPage';

test.describe('SEPAFlow UI', () => {
  test('submitter logs in, previews the live fee, submits a transfer, and sees it settle', async ({ page, data }) => {
    const login = new LoginPage(page);
    await login.goto();
    await login.loginAsSubmitter();
    await expect(page.getByTestId('app-view')).toBeVisible();
    await expect(page.getByTestId('current-user')).toHaveText(ACCOUNTS.submitter.email);
    await expect(page.getByTestId('current-role')).toHaveText('submitter');

    const transfer = new TransferPage(page);
    await transfer.fillAmount(1002);
    await expect(transfer.feePreview).toHaveText('Fee €2.51 · Total €1004.51');
    await transfer.fillAmount(100);
    await expect(transfer.feePreview).toHaveText('Fee €1.00 · Total €101.00');

    const input = data.createTransferData({ amount: 1002 });
    await transfer.fillForm(input);
    await expect(transfer.feePreview).toHaveText('Fee €2.51 · Total €1004.51');
    await transfer.submit();

    await expect(transfer.successMessage).toBeVisible();
    await expect(transfer.successMessage).toContainText(input.reference);
    await expect(transfer.successMessage).toContainText('PENDING');

    await expect(transfer.statusBadgeFor(input.reference)).toHaveText('SETTLED', { timeout: 5_000 });
    await expect(transfer.referenceCellFor(input.reference)).toHaveText(input.reference);
    await expect(transfer.ibanCellFor(input.reference)).toHaveText(input.iban);
    await expect(transfer.amountCellFor(input.reference)).toHaveText('€1002.00');
    await expect(transfer.feeCellFor(input.reference)).toHaveText('€2.51');
    await expect(transfer.totalCellFor(input.reference)).toHaveText('€1004.51');
  });

  test('submitter sees a validation error for an invalid IBAN and no transfer appears', async ({ submitterPage, data }) => {
    const transfer = new TransferPage(submitterPage);
    const input = data.createTransferData({ iban: 'BE1234567890' });
    await transfer.fillForm(input);
    await transfer.submit();

    await expect(transfer.errorMessage).toBeVisible();
    await expect(transfer.errorMessage).toHaveText('IBAN must be BE followed by 14 digits');
    await expect(transfer.successMessage).toBeHidden();
    await expect(transfer.rowForReference(input.reference)).toHaveCount(0);
  });

  test('approver approves an AWAITING_APPROVAL transfer in the UI and sees it settle', async ({ approverPage, submitterApi, data }) => {
    const input = data.createTransferData({ amount: 9000 });
    const created = await submitterApi.createTransfer(input);
    expect(created.status).toBe(201);

    const approval = new ApprovalPage(approverPage);
    await expect(approval.rowForReference(input.reference)).toBeVisible({ timeout: 5_000 });
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('AWAITING_APPROVAL', { timeout: 5_000 });
    await expect(approval.amountCellFor(input.reference)).toHaveText('€9000.00');
    await expect(approval.feeCellFor(input.reference)).toHaveText('€22.50');
    await expect(approval.totalCellFor(input.reference)).toHaveText('€9022.50');

    await approval.approveTransfer(input.reference);
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('SETTLED', { timeout: 5_000 });
    await expect(approval.approveButtonFor(input.reference)).toHaveCount(0);
    await expect(approval.rejectButtonFor(input.reference)).toHaveCount(0);
  });

  test('approver rejects a transfer in the UI with a mandatory reason', async ({ approverPage, submitterApi, data }) => {
    const input = data.createTransferData({ amount: 7500 });
    const created = await submitterApi.createTransfer(input);
    expect(created.status).toBe(201);

    const approval = new ApprovalPage(approverPage);
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('AWAITING_APPROVAL', { timeout: 5_000 });

    await approval.openRejectDialog(input.reference);
    await expect(approval.rejectDialog).toBeVisible();
    await approval.confirmReject();
    await expect(approval.rejectError).toBeVisible();
    await expect(approval.rejectError).toHaveText('A rejection reason is required');
    await expect(approval.rejectDialog).toBeVisible();

    const reason = `Duplicate invoice ${input.reference}`;
    await approval.fillRejectReason(reason);
    await approval.confirmReject();
    await expect(approval.rejectDialog).toBeHidden();
    await expect(approval.statusBadgeFor(input.reference)).toHaveText('REJECTED', { timeout: 5_000 });
    await expect(approval.rejectionReasonFor(input.reference)).toHaveText(`Reason: ${reason}`);
  });
});
