import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { ApiClient, type Role, type Session } from './api-client';
import { ACCOUNTS, storageStateFor } from './auth';
import { DbHelper } from './db-helper';
import * as testData from './test-data';

export * from './api-client';
export * from './auth';
export * from './db-helper';
export * from './test-data';
export { expect };

interface TestFixtures {
  api: ApiClient;
  submitterApi: ApiClient;
  approverApi: ApiClient;
  data: typeof testData;
  submitterPage: Page;
  approverPage: Page;
}

interface WorkerFixtures {
  db: DbHelper;
}

function requireBaseURL(baseURL: string | undefined): string {
  if (!baseURL) throw new Error('Playwright use.baseURL must be configured');
  return baseURL;
}

async function loginClient(baseURL: string, role: Role): Promise<ApiClient> {
  const client = await ApiClient.create(baseURL);
  try {
    await client.login(ACCOUNTS[role].email, ACCOUNTS[role].password);
    return client;
  } catch (error) {
    await client.dispose();
    throw error;
  }
}

async function openRolePage(
  browser: Browser,
  baseURL: string,
  role: Role,
): Promise<{ page: Page; context: BrowserContext }> {
  const client = await ApiClient.create(baseURL);
  const session: Session = await client
    .login(ACCOUNTS[role].email, ACCOUNTS[role].password)
    .finally(() => client.dispose());
  const context = await browser.newContext({
    baseURL,
    storageState: storageStateFor(baseURL, session),
  });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByTestId('app-view')).toBeVisible();
  return { page, context };
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  db: [
    async ({}, use) => {
      const db = new DbHelper();
      await use(db);
      db.close();
    },
    { scope: 'worker' },
  ],

  api: async ({ baseURL }, use) => {
    const client = await ApiClient.create(requireBaseURL(baseURL));
    await use(client);
    await client.dispose();
  },

  submitterApi: async ({ baseURL }, use) => {
    const client = await loginClient(requireBaseURL(baseURL), 'submitter');
    await use(client);
    await client.dispose();
  },

  approverApi: async ({ baseURL }, use) => {
    const client = await loginClient(requireBaseURL(baseURL), 'approver');
    await use(client);
    await client.dispose();
  },

  data: async ({}, use) => {
    await use(testData);
  },

  submitterPage: async ({ browser, baseURL }, use) => {
    const { page, context } = await openRolePage(browser, requireBaseURL(baseURL), 'submitter');
    await use(page);
    await context.close();
  },

  approverPage: async ({ browser, baseURL }, use) => {
    const { page, context } = await openRolePage(browser, requireBaseURL(baseURL), 'approver');
    await use(page);
    await context.close();
  },
});
