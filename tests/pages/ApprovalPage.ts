import type { Locator, Page } from '@playwright/test';

export class ApprovalPage {
  readonly transfersTable: Locator;
  readonly transfersError: Locator;
  readonly logoutButton: Locator;
  readonly rejectDialog: Locator;
  readonly rejectReasonInput: Locator;
  readonly confirmRejectButton: Locator;
  readonly cancelRejectButton: Locator;
  readonly rejectError: Locator;

  constructor(private readonly page: Page) {
    this.transfersTable = page.getByTestId('transfers-table');
    this.transfersError = page.getByTestId('transfers-error');
    this.logoutButton = page.getByRole('button', { name: 'Log out' });
    this.rejectDialog = page.getByRole('dialog', { name: 'Reject transfer' });
    this.rejectReasonInput = this.rejectDialog.getByLabel('Rejection reason');
    this.confirmRejectButton = this.rejectDialog.getByRole('button', { name: 'Confirm rejection' });
    this.cancelRejectButton = this.rejectDialog.getByRole('button', { name: 'Cancel' });
    this.rejectError = this.rejectDialog.getByTestId('reject-error');
  }

  rowForReference(reference: string): Locator {
    return this.page.getByTestId('transfer-row').filter({ hasText: reference });
  }

  amountCellFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('amount-cell');
  }

  feeCellFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('fee-cell');
  }

  totalCellFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('total-cell');
  }

  statusBadgeFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('status-badge');
  }

  rejectionReasonFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('rejection-reason');
  }

  approveButtonFor(reference: string): Locator {
    return this.rowForReference(reference).getByRole('button', { name: 'Approve', exact: true });
  }

  rejectButtonFor(reference: string): Locator {
    return this.rowForReference(reference).getByRole('button', { name: 'Reject', exact: true });
  }

  async approveTransfer(reference: string): Promise<void> {
    await this.approveButtonFor(reference).click();
  }

  async openRejectDialog(reference: string): Promise<void> {
    await this.rejectButtonFor(reference).click();
  }

  async fillRejectReason(reason: string): Promise<void> {
    await this.rejectReasonInput.fill(reason);
  }

  async confirmReject(): Promise<void> {
    await this.confirmRejectButton.click();
  }

  async cancelReject(): Promise<void> {
    await this.cancelRejectButton.click();
  }

  async rejectTransfer(reference: string, reason: string): Promise<void> {
    await this.openRejectDialog(reference);
    await this.fillRejectReason(reason);
    await this.confirmReject();
  }
}
