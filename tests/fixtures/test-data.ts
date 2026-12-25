import { randomInt, randomUUID } from 'node:crypto';
import type { CreateTransferInput } from './api-client';

export const VALID_BE_IBAN_PATTERN = /^BE[0-9]{14}$/;

/** Unique valid Belgian IBAN: BE + 14 random digits (format per PAY-101). */
export function generateBelgianIban(): string {
  let digits = '';
  for (let i = 0; i < 14; i += 1) digits += randomInt(0, 10);
  return `BE${digits}`;
}

/** Unique transfer reference per call, safe under fully parallel execution. */
export function generateReference(prefix = 'TRF'): string {
  return `${prefix}-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

/** Unique transfer payload with sensible defaults; override only the fields under test. */
export function createTransferData(overrides: Partial<CreateTransferInput> = {}): CreateTransferInput {
  return {
    iban: generateBelgianIban(),
    amount: 250,
    reference: generateReference(),
    beneficiary: 'SEPAFlow Test Beneficiary',
    ...overrides,
  };
}
