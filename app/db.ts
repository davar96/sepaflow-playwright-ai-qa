import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type TransferStatus = 'PENDING' | 'PROCESSING' | 'SETTLED' | 'AWAITING_APPROVAL' | 'REJECTED';

export interface TransferRow {
  id: string; reference: string; iban: string; beneficiary: string;
  amount_cents: number; fee_cents: number; total_cents: number;
  status: TransferStatus; created_by: string; approved_by: string | null;
  rejection_reason: string | null; created_at: string;
}

export interface QueueEventRow {
  id: number; transfer_id: string; event_type: string; payload_json: string; created_at: string;
}

const dbPath = process.env.DB_PATH ?? './data/sepaflow.db';
if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true });
export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');

db.exec(`
  CREATE TABLE IF NOT EXISTS transfers (
    id TEXT PRIMARY KEY, reference TEXT NOT NULL, iban TEXT NOT NULL,
    beneficiary TEXT NOT NULL DEFAULT '', amount_cents INTEGER NOT NULL,
    fee_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL, status TEXT NOT NULL,
    created_by TEXT NOT NULL, approved_by TEXT, rejection_reason TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS queue_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, transfer_id TEXT NOT NULL, event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_queue_events_transfer ON queue_events (transfer_id, id);
`);

export const getTransfer = (id: string): TransferRow | undefined =>
  db.prepare('SELECT * FROM transfers WHERE id = ?').get(id) as unknown as TransferRow | undefined;

export const listTransfers = (): TransferRow[] =>
  db.prepare('SELECT * FROM transfers ORDER BY created_at DESC, rowid DESC').all() as unknown as TransferRow[];

export const listEvents = (transferId: string): QueueEventRow[] =>
  db.prepare('SELECT * FROM queue_events WHERE transfer_id = ? ORDER BY id ASC').all(transferId) as unknown as QueueEventRow[];

export function insertEvent(transferId: string, eventType: string, payload: unknown): void {
  db.prepare('INSERT INTO queue_events (transfer_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?)')
    .run(transferId, eventType, JSON.stringify(payload), new Date().toISOString());
}

export function resetDb(): void {
  db.exec('DELETE FROM queue_events; DELETE FROM transfers;');
}
