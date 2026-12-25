import { request, type APIRequestContext } from '@playwright/test';

export type Role = 'submitter' | 'approver';

export interface SessionUser {
  email: string;
  role: Role;
}

export interface Session {
  token: string;
  user: SessionUser;
}

export type TransferStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SETTLED'
  | 'AWAITING_APPROVAL'
  | 'REJECTED';

export interface Transfer {
  id: string;
  reference: string;
  iban: string;
  beneficiary: string;
  amount: number;
  fee: number;
  total: number;
  amountCents: number;
  feeCents: number;
  totalCents: number;
  currency: string;
  status: TransferStatus;
  createdBy: string;
  approvedBy: string | null;
  rejectionReason: string | null;
  createdAt: string;
}

export interface QueueEvent {
  id: number;
  transferId: string;
  eventType: string;
  event_type: string;
  payload: Record<string, unknown>;
  payload_json: string;
  createdAt: string;
  created_at: string;
}

export interface CreateTransferInput {
  iban: string;
  amount: number | string;
  reference: string;
  beneficiary?: string;
}

export interface ErrorBody {
  error: string;
  message: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  bugMode: string | null;
  time: string;
}

export type ApiResult<T> = {
  status: number;
  ok: boolean;
  body: T & Partial<ErrorBody>;
};

type HttpMethod = 'GET' | 'POST';

export class ApiClient {
  private constructor(
    private readonly context: APIRequestContext,
    private session?: Session,
  ) {}

  static async create(baseURL: string): Promise<ApiClient> {
    const context = await request.newContext({ baseURL });
    return new ApiClient(context);
  }

  get token(): string | undefined {
    return this.session?.token;
  }

  async login(email: string, password: string): Promise<Session> {
    const res = await this.call<Session>('POST', '/api/auth/login', { email, password }, false);
    if (!res.ok) {
      throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    this.session = res.body;
    return this.session;
  }

  async dispose(): Promise<void> {
    await this.context.dispose();
  }

  health(): Promise<ApiResult<HealthResponse>> {
    return this.call<HealthResponse>('GET', '/api/health', undefined, false);
  }

  createTransfer(input: CreateTransferInput): Promise<ApiResult<Transfer>> {
    return this.call<Transfer>('POST', '/api/transfers', input);
  }

  listTransfers(): Promise<ApiResult<Transfer[]>> {
    return this.call<Transfer[]>('GET', '/api/transfers');
  }

  getTransfer(id: string): Promise<ApiResult<Transfer>> {
    return this.call<Transfer>('GET', `/api/transfers/${encodeURIComponent(id)}`);
  }

  approve(id: string): Promise<ApiResult<Transfer>> {
    return this.call<Transfer>('POST', `/api/transfers/${encodeURIComponent(id)}/approve`);
  }

  reject(id: string, reason?: string): Promise<ApiResult<Transfer>> {
    const body = reason === undefined ? {} : { reason };
    return this.call<Transfer>('POST', `/api/transfers/${encodeURIComponent(id)}/reject`, body);
  }

  getQueueEvents(transferId: string): Promise<ApiResult<QueueEvent[]>> {
    return this.call<QueueEvent[]>('GET', `/api/queue/events/${encodeURIComponent(transferId)}`);
  }

  private async call<T>(
    method: HttpMethod,
    path: string,
    data?: any,
    withAuth = true,
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = {};
    if (withAuth && this.session) headers.Authorization = `Bearer ${this.session.token}`;
    const options: { method: HttpMethod; headers: Record<string, string>; data?: any } = { method, headers };
    if (data !== undefined) options.data = data;

    const response = await this.context.fetch(path, options);
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { status: response.status(), ok: response.ok(), body: body as T & Partial<ErrorBody> };
  }
}
