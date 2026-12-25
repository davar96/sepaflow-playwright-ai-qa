import type { Locator, Page } from '@playwright/test';
import type { CreateTransferInput } from '../fixtures/api-client';

export class TransferPage {
  readonly beneficiaryInput: Locator;
  readonly ibanInput: Locator;
  readonly amountInput: Locator;
  readonly referenceInput: Locator;
  readonly feePreview: Locator;
  readonly submitButton: Locator;
  readonly successMessage: Locator;
  readonly errorMessage: Locator;
  readonly transfersTable: Locator;
  readonly transfersBody: Locator;
  readonly emptyState: Locator;

  constructor(private readonly page: Page) {
    this.beneficiaryInput = page.getByLabel('Beneficiary');
    this.ibanInput = page.getByLabel('IBAN');
    this.amountInput = page.getByLabel('Amount (EUR)');
    this.referenceInput = page.getByLabel('Reference');
    this.feePreview = page.getByTestId('fee-preview');
    this.submitButton = page.getByTestId('transfer-submit');
    this.successMessage = page.getByTestId('transfer-success');
    this.errorMessage = page.getByTestId('transfer-error');
    this.transfersTable = page.getByTestId('transfers-table');
    this.transfersBody = page.getByTestId('transfers-body');
    this.emptyState = page.getByTestId('empty-state');
  }

  async fillBeneficiary(beneficiary: string): Promise<void> {
    await this.beneficiaryInput.fill(beneficiary);
  }

  async fillIban(iban: string): Promise<void> {
    await this.ibanInput.fill(iban);
  }

  async fillAmount(amount: number | string): Promise<void> {
    await this.amountInput.fill(String(amount));
  }

  async fillReference(reference: string): Promise<void> {
    await this.referenceInput.fill(reference);
  }

  async fillForm(input: CreateTransferInput): Promise<void> {
    if (input.beneficiary !== undefined) await this.fillBeneficiary(input.beneficiary);
    await this.fillIban(input.iban);
    await this.fillAmount(input.amount);
    await this.fillReference(input.reference);
  }

  async submit(): Promise<void> {
    await this.submitButton.click();
  }

  async createTransfer(input: CreateTransferInput): Promise<void> {
    await this.fillForm(input);
    await this.submit();
  }

  rowForReference(reference: string): Locator {
    return this.page.getByTestId('transfer-row').filter({ hasText: reference });
  }

  referenceCellFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('reference-cell');
  }

  ibanCellFor(reference: string): Locator {
    return this.rowForReference(reference).getByTestId('iban-cell');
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
}
