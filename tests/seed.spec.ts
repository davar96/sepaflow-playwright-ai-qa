import { test, expect } from '@playwright/test';
import { ACCOUNTS } from './fixtures/auth';
import { LoginPage } from './pages/LoginPage';

// Seed for Playwright Test Agents: authenticates as submitter and ends on the dashboard.
test('seed: submitter logs in and lands on the dashboard', async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.loginAsSubmitter();

  await expect(page.getByTestId('app-view')).toBeVisible();
  await expect(page.getByTestId('current-user')).toHaveText(ACCOUNTS.submitter.email);
  await expect(page.getByTestId('current-role')).toHaveText('submitter');
  await expect(page.getByTestId('transfer-form')).toBeVisible();
});
