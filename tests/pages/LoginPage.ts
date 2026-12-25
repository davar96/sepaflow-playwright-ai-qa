import type { Locator, Page } from '@playwright/test';
import { ACCOUNTS } from '../fixtures/auth';

export class LoginPage {
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly errorMessage: Locator;

  constructor(private readonly page: Page) {
    this.emailInput = page.getByLabel('Email');
    this.passwordInput = page.getByLabel('Password');
    this.submitButton = page.getByRole('button', { name: 'Sign in' });
    this.errorMessage = page.getByTestId('login-error');
  }

  async goto(): Promise<void> {
    await this.page.goto('/');
  }

  async login(email: string, password: string): Promise<void> {
    await this.emailInput.fill(email);
    await this.passwordInput.fill(password);
    await this.submitButton.click();
  }

  async loginAsSubmitter(): Promise<void> {
    await this.login(ACCOUNTS.submitter.email, ACCOUNTS.submitter.password);
  }

  async loginAsApprover(): Promise<void> {
    await this.login(ACCOUNTS.approver.email, ACCOUNTS.approver.password);
  }
}
