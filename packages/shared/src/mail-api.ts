export type MessageDirection = "inbound" | "outbound";

export interface MessageRecord {
  id: number;
  channel: "sms";
  source: string;
  country: string;
  linePhone: string;
  providerMessageId: string;
  direction: MessageDirection;
  from: string | null;
  fromRaw: string | null;
  to: string | null;
  body: string;
  receivedAt: string;
  createdAt: string;
}

export interface MessageListQuery {
  q?: string;
  source?: string;
  country?: string;
  from?: string;
  since?: string | number;
  until?: string | number;
  limit?: number;
  offset?: number;
}

export interface MessageListResponse {
  items: MessageRecord[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface IngestResponse {
  ok: true;
  id: number;
  deduped: boolean;
}

export interface HealthResponse {
  status: "ok";
  database: "ok";
  sources: number;
}

export interface ErrorResponse {
  error: string;
}
