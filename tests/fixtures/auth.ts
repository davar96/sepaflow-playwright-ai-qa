import type { Role, Session } from './api-client';

export interface Account {
  email: string;
  password: string;
  role: Role;
}

export const ACCOUNTS: Record<Role, Account> = {
  submitter: { email: 'submitter@sepaflow.be', password: 'sepaflow', role: 'submitter' },
  approver: { email: 'approver@sepaflow.be', password: 'sepaflow', role: 'approver' },
};

export interface StorageState {
  cookies: [];
  origins: Array<{
    origin: string;
    localStorage: Array<{ name: string; value: string }>;
  }>;
}

/** Builds Playwright storageState from an API session so the UI boots logged in. */
export function storageStateFor(baseURL: string, session: Session): StorageState {
  return {
    cookies: [],
    origins: [
      {
        origin: new URL(baseURL).origin,
        localStorage: [
          { name: 'sepa_token', value: session.token },
          { name: 'sepa_user', value: JSON.stringify(session.user) },
        ],
      },
    ],
  };
}
