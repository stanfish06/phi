import net from "node:net";
import tls from "node:tls";

export interface ImapConnectionOptions {
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ImapCommandResult {
  status: "OK" | "NO" | "BAD";
  text: string;
  records: ImapRecord[];
}

export interface ImapRecord {
  segments: Array<string | Buffer>;
  text: string;
}

export interface ImapSelectInfo {
  exists: number;
  uidValidity: number | null;
  uidNext: number | null;
}

export interface ImapFetchedMessage {
  uid: number;
  flags: string[];
  internalDate?: string;
  body: Buffer;
}

export interface ImapFlagsMessage {
  uid: number;
  flags: string[];
}

export class ImapError extends Error {
  status?: string;
  response?: string;

  constructor(message: string, details: { status?: string; response?: string } = {}) {
    super(message);
    this.name = "ImapError";
    this.status = details.status;
    this.response = details.response;
  }
}

class ByteQueue {
  private chunks: Buffer[] = [];
  private length = 0;

  get readableLength(): number {
    return this.length;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
  }

  private findCrlf(): number {
    let position = 0;
    let previous = -1;
    for (const chunk of this.chunks) {
      for (let index = 0; index < chunk.length; index += 1) {
        const byte = chunk[index] as number;
        if (previous === 13 && byte === 10) return position + index - 1;
        previous = byte;
      }
      position += chunk.length;
    }
    return -1;
  }

  readLine(): string | null {
    const index = this.findCrlf();
    if (index < 0) return null;
    const line = this.consume(index);
    this.consume(2);
    return line.toString("utf8");
  }

  consume(count: number): Buffer {
    if (count === 0) return Buffer.alloc(0);
    if (count < 0 || count > this.length)
      throw new Error("IMAP parser consumed more than buffered");
    const parts: Buffer[] = [];
    let remaining = count;
    while (remaining > 0) {
      const chunk = this.chunks[0];
      if (!chunk) throw new Error("IMAP parser buffer underflow");
      if (chunk.length <= remaining) {
        parts.push(chunk);
        this.chunks.shift();
        remaining -= chunk.length;
      } else {
        parts.push(chunk.subarray(0, remaining));
        this.chunks[0] = chunk.subarray(remaining);
        remaining = 0;
      }
    }
    this.length -= count;
    return parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts, count);
  }
}

function quoteImapString(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new ImapError("IMAP string contains a forbidden character");
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

interface ActiveCommand {
  tag: string;
  onRecord?: (record: ImapRecord) => void;
  collect: boolean;
  records: ImapRecord[];
  resolve: (result: ImapCommandResult) => void;
  reject: (error: Error) => void;
  settled: boolean;
}

export class ImapClient {
  private readonly options: ImapConnectionOptions;
  private readonly socket: net.Socket | tls.TLSSocket;
  private readonly queue = new ByteQueue();
  private active: ActiveCommand | null = null;
  private segments: Array<string | Buffer> = [];
  private pendingLiteralSize: number | null = null;
  private tagCounter = 0;
  private greeted = false;
  private connected = false;
  private readyResolved = false;
  private readyReject: (error: Error) => void = () => {};
  private closed = false;
  private failure: Error | null = null;

  private constructor(options: ImapConnectionOptions) {
    this.options = options;
    if (options.tls) {
      this.socket = tls.connect({
        host: options.host,
        port: options.port,
        servername: net.isIP(options.host) ? undefined : options.host,
      });
    } else {
      this.socket = net.connect({ host: options.host, port: options.port });
    }
  }

  static async connect(options: ImapConnectionOptions): Promise<ImapClient> {
    const client = new ImapClient(options);
    try {
      await client.open();
      await client.login();
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  private open(): Promise<void> {
    const timeoutMs = this.options.timeoutMs ?? 30_000;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const resolveReady = () => {
        if (settled) return;
        settled = true;
        this.readyResolved = true;
        resolve();
      };
      const rejectReady = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      this.readyReject = rejectReady;
      this.maybeReady = () => {
        if (this.connected && this.greeted) resolveReady();
      };

      if (this.options.signal?.aborted) {
        rejectReady(new Error("IMAP sync aborted"));
        this.socket.destroy();
        return;
      }
      const onAbort = () => {
        this.fail(new Error("IMAP sync aborted"));
        this.socket.destroy();
      };
      this.options.signal?.addEventListener("abort", onAbort, { once: true });
      this.socket.once("close", () => this.options.signal?.removeEventListener("abort", onAbort));

      this.socket.setTimeout(timeoutMs, () => {
        const error = new ImapError(`IMAP connection timed out after ${timeoutMs}ms`);
        this.fail(error);
        this.socket.destroy();
      });
      this.socket.on("error", (error) => {
        this.fail(error);
        rejectReady(error);
      });
      this.socket.on("close", () => {
        this.closed = true;
        this.fail(new ImapError("IMAP connection closed"));
        rejectReady(new ImapError("IMAP connection closed before greeting"));
      });
      this.socket.once(this.options.tls ? "secureConnect" : "connect", () => {
        this.connected = true;
        this.maybeReady?.();
      });
      this.socket.on("data", (chunk: Buffer) => {
        this.queue.push(chunk);
        try {
          this.drain();
        } catch (error) {
          this.fail(error instanceof Error ? error : new Error(String(error)));
          this.socket.destroy();
        }
      });
    });
  }

  private maybeReady: (() => void) | null = null;

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    if (this.active && !this.active.settled) {
      const active = this.active;
      active.settled = true;
      this.active = null;
      active.reject(error);
    }
    if (!this.readyResolved) {
      this.readyReject(error);
    }
  }

  private drain(): void {
    while (true) {
      const record = this.readRecord();
      if (!record) return;
      if (!this.greeted) {
        if (/^\* (OK|PREAUTH)\b/i.test(record.text)) {
          this.greeted = true;
          this.maybeReady?.();
          continue;
        }
        if (/^\* BYE\b/i.test(record.text)) {
          this.fail(new ImapError("IMAP server rejected connection", { response: record.text }));
          this.socket.destroy();
          return;
        }
        // Ignore any other pre-greeting untagged response; some servers send capabilities first.
        continue;
      }
      this.handleRecord(record);
    }
  }

  private readRecord(): ImapRecord | null {
    while (true) {
      if (this.pendingLiteralSize !== null) {
        if (this.queue.readableLength < this.pendingLiteralSize) return null;
        const literal = this.queue.consume(this.pendingLiteralSize);
        this.segments.push(literal);
        this.pendingLiteralSize = null;
        continue;
      }
      const line = this.queue.readLine();
      if (line === null) return null;
      const literalMatch = /\{(\d+)\+?\}$/.exec(line);
      if (literalMatch) {
        this.segments.push(line);
        this.pendingLiteralSize = Number(literalMatch[1]);
        continue;
      }
      this.segments.push(line);
      const segments = this.segments;
      this.segments = [];
      let literalIndex = 0;
      const text = segments
        .map((segment) => {
          if (typeof segment === "string") return segment;
          const placeholder = `\uE000L${literalIndex}\uE001`;
          literalIndex += 1;
          return placeholder;
        })
        .join("");
      return { segments, text };
    }
  }

  private handleRecord(record: ImapRecord): void {
    const active = this.active;
    if (!active) {
      if (/^\* BYE\b/i.test(record.text)) {
        this.fail(new ImapError("IMAP server closed the connection", { response: record.text }));
      }
      return;
    }
    if (record.text.startsWith(`${active.tag} `)) {
      const response = record.text.slice(active.tag.length + 1);
      const statusToken = response.split(" ", 1)[0]?.toUpperCase() ?? "";
      const status =
        statusToken === "OK" || statusToken === "NO" || statusToken === "BAD"
          ? (statusToken as "OK" | "NO" | "BAD")
          : "BAD";
      active.settled = true;
      this.active = null;
      active.resolve({
        status,
        text: response.slice(statusToken.length).trim(),
        records: active.records,
      });
      return;
    }
    if (record.text.startsWith("+")) return;
    if (!record.text.startsWith("* ")) return;
    if (active.collect) active.records.push(record);
    if (active.onRecord) {
      try {
        active.onRecord(record);
      } catch (error) {
        active.settled = true;
        this.active = null;
        active.reject(error instanceof Error ? error : new Error(String(error)));
        this.socket.destroy();
      }
    }
  }

  private command(
    command: string,
    options: { onRecord?: (record: ImapRecord) => void; collect?: boolean } = {},
  ): Promise<ImapCommandResult> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.closed) return Promise.reject(new ImapError("IMAP connection is closed"));
    if (this.active) return Promise.reject(new ImapError("IMAP command already in progress"));
    const tag = `A${++this.tagCounter}`;
    return new Promise<ImapCommandResult>((resolve, reject) => {
      const active: ActiveCommand = {
        tag,
        onRecord: options.onRecord,
        collect: Boolean(options.collect),
        records: [],
        resolve,
        reject,
        settled: false,
      };
      this.active = active;
      try {
        this.socket.write(`${tag} ${command}\r\n`);
      } catch (error) {
        active.settled = true;
        this.active = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async run(
    command: string,
    options: { collect?: boolean } = {},
  ): Promise<ImapCommandResult> {
    const result = await this.command(command, options);
    if (result.status !== "OK") {
      throw new ImapError(
        `IMAP command failed: ${command.split(" ", 1)[0]} ${result.status} ${result.text}`.trim(),
        {
          status: result.status,
          response: result.text,
        },
      );
    }
    return result;
  }

  private async login(): Promise<void> {
    const command = `LOGIN ${quoteImapString(this.options.username)} ${quoteImapString(this.options.password)}`;
    const result = await this.command(command);
    if (result.status !== "OK") {
      throw new ImapError(
        `IMAP login failed for ${this.options.username}: ${result.status} ${result.text}`.trim(),
        { status: result.status, response: result.text },
      );
    }
  }

  async select(folder: string): Promise<ImapSelectInfo> {
    const result = await this.run(`SELECT ${quoteImapString(folder)}`, { collect: true });
    let exists = 0;
    let uidValidity: number | null = null;
    let uidNext: number | null = null;
    for (const record of result.records) {
      const existsMatch = /^\*\s+(\d+)\s+EXISTS\b/i.exec(record.text);
      if (existsMatch) exists = Number(existsMatch[1]);
      const validityMatch = /\[UIDVALIDITY\s+(\d+)\]/i.exec(record.text);
      if (validityMatch) uidValidity = Number(validityMatch[1]);
      const nextMatch = /\[UIDNEXT\s+(\d+)\]/i.exec(record.text);
      if (nextMatch) uidNext = Number(nextMatch[1]);
    }
    return { exists, uidValidity, uidNext };
  }

  async uidFetchMessages(
    range: string,
    onMessage: (message: ImapFetchedMessage) => void,
  ): Promise<void> {
    const result = await this.command(`UID FETCH ${range} (UID FLAGS INTERNALDATE BODY.PEEK[])`, {
      onRecord: (record) => {
        const message = parseFetchRecord(record);
        if (!message) return;
        if (!message.body) {
          throw new ImapError(`IMAP FETCH response for UID ${message.uid} has no BODY[]`);
        }
        onMessage({
          uid: message.uid,
          flags: message.flags,
          internalDate: message.internalDate,
          body: message.body,
        });
      },
    });
    if (result.status !== "OK") {
      throw new ImapError(`IMAP UID FETCH failed: ${result.status} ${result.text}`.trim(), {
        status: result.status,
        response: result.text,
      });
    }
  }

  async uidFetchFlags(
    range: string,
    onMessage: (message: ImapFlagsMessage) => void,
  ): Promise<void> {
    const result = await this.command(`UID FETCH ${range} (UID FLAGS)`, {
      onRecord: (record) => {
        const message = parseFetchRecord(record);
        if (message) onMessage({ uid: message.uid, flags: message.flags });
      },
    });
    if (result.status !== "OK") {
      throw new ImapError(`IMAP UID FETCH flags failed: ${result.status} ${result.text}`.trim(), {
        status: result.status,
        response: result.text,
      });
    }
  }

  async logout(): Promise<void> {
    if (this.closed || this.failure) {
      this.close();
      return;
    }
    try {
      const result = await this.command("LOGOUT");
      void result;
    } catch {
      // best effort logout
    } finally {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.end();
    } catch {
      // ignore
    }
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
  }
}

interface ParsedFetchRecord {
  uid: number;
  flags: string[];
  internalDate?: string;
  body?: Buffer;
}

export function parseFetchRecord(record: ImapRecord): ParsedFetchRecord | null {
  if (!/^\*\s+\d+\s+FETCH\b/i.test(record.text)) return null;
  const uidMatch = /\bUID\s+(\d+)\b/i.exec(record.text);
  if (!uidMatch) return null;
  const flagsMatch = /\bFLAGS\s+\(([^)]*)\)/i.exec(record.text);
  const flags = flagsMatch ? (flagsMatch[1] as string).trim().split(/\s+/).filter(Boolean) : [];
  const dateMatch = /\bINTERNALDATE\s+"([^"]*)"/i.exec(record.text);
  const literalMatch =
    /\b(?:BODY(?:\.PEEK)?\[[^\]]*\]|RFC822)\s*(?:\{\d+\})?\s*\uE000L(\d+)\uE001/i.exec(record.text);
  const literals = record.segments.filter((segment): segment is Buffer => Buffer.isBuffer(segment));
  const body =
    literalMatch && literalMatch[1] !== undefined ? literals[Number(literalMatch[1])] : undefined;
  return {
    uid: Number(uidMatch[1]),
    flags,
    internalDate: dateMatch?.[1],
    body,
  };
}

export function formatImapFlags(flags: string[]): string {
  const map: Record<string, string> = {
    "\\seen": "S",
    "\\answered": "R",
    "\\flagged": "F",
    "\\deleted": "T",
    "\\draft": "D",
  };
  const letters = new Set<string>();
  for (const flag of flags) {
    const letter = map[flag.toLowerCase()];
    if (letter) letters.add(letter);
  }
  return [...letters].sort().join("");
}
