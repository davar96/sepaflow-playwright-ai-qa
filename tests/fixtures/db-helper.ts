import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

export interface TransferDbRow {
  id: string;
  reference: string;
  iban: string;
  beneficiary: string;
  amount_cents: number;
  fee_cents: number;
  total_cents: number;
  status: string;
  created_by: string;
  approved_by: string | null;
  rejection_reason: string | null;
  created_at: string;
}

export interface QueueEventDbRow {
  id: number;
  transfer_id: string;
  event_type: string;
  payload_json: string;
  created_at: string;
}

/**
 * Read-only SQLite reader for backend assertions. Never writes to the app database.
 */
export class DbHelper {
  private readonly db: DatabaseSync;

  constructor(dbPath = process.env.DB_PATH ?? './data/sepaflow.db') {
    this.db = new DatabaseSync(resolve(dbPath), { readOnly: true });
    this.db.exec('PRAGMA busy_timeout = 5000;');
  }

  getTransfer(id: string): TransferDbRow | undefined {
    return this.db
      .prepare('SELECT * FROM transfers WHERE id = ?')
      .get(id) as unknown as TransferDbRow | undefined;
  }

  getTransferByReference(reference: string): TransferDbRow | undefined {
    return this.db
      .prepare('SELECT * FROM transfers WHERE reference = ?')
      .get(reference) as unknown as TransferDbRow | undefined;
  }

  getQueueEvents(transferId: string): QueueEventDbRow[] {
    return this.db
      .prepare('SELECT * FROM queue_events WHERE transfer_id = ? ORDER BY id ASC')
      .all(transferId) as unknown as QueueEventDbRow[];
  }

  close(): void {
    this.db.close();
  }
}
