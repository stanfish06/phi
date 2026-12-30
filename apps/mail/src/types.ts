export interface InboundMessage {
  providerMessageId: string;
  fromRaw: string | null;
  from: string | null;
  to: string | null;
  body: string;
  receivedAt: number;
  raw: unknown;
}

export interface IngestResult {
  id: number;
  deduped: boolean;
}
