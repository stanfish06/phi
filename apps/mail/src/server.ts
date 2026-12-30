import type { Database } from "bun:sqlite";
import type { ErrorResponse, MessageListQuery, MessageListResponse, PhiConfig } from "@phi/shared";
import { PayloadError, extractRequestToken, parseWebhookPayload, tokensEqual } from "./adapters";
import { getEmailSettings } from "./email/store";
import { syncImapAccounts } from "./imap/sync";
import { getMessage, insertMessage, listMessages, openDatabase, upsertLine } from "./store";

export interface MailServerServices {
  messages: boolean;
  email: boolean;
}

export interface MailServerOptions {
  port?: number;
  quiet?: boolean;
  services?: MailServerServices;
}

export interface MailServer {
  server: ReturnType<typeof Bun.serve>;
  db: Database;
  url: string;
  stop: () => void;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function errorResponse(error: string, status: number): Response {
  const body: ErrorResponse = { error };
  return jsonResponse(body, status);
}

function logEvent(level: "info" | "error", msg: string, fields: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }));
}

function parsePositiveInt(value: string, name: string, fallback?: number): number {
  if (value === "") {
    if (fallback !== undefined) return fallback;
    throw new Error(`${name} is required`);
  }
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a non-negative integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} is too large`);
  return parsed;
}

function parseListQuery(url: URL): MessageListQuery {
  const params = url.searchParams;
  const query: MessageListQuery = {};
  for (const key of ["q", "source", "country", "from", "since", "until"] as const) {
    const value = params.get(key);
    if (value !== null && value !== "") query[key] = value;
  }
  const limitRaw = params.get("limit");
  if (limitRaw !== null) {
    const limit = parsePositiveInt(limitRaw, "limit", 50);
    if (limit < 1 || limit > 500) throw new Error("limit must be between 1 and 500");
    query.limit = limit;
  }
  const offsetRaw = params.get("offset");
  if (offsetRaw !== null) {
    query.offset = parsePositiveInt(offsetRaw, "offset", 0);
  }
  return query;
}

export function startMailServer(config: PhiConfig, options: MailServerOptions = {}): MailServer {
  if (!config.mail.enabled) {
    throw new Error("mail service is disabled in config");
  }
  const db = openDatabase(config.mail.databasePath);
  for (const source of config.mail.sources) upsertLine(db, source);
  const sources = new Map(config.mail.sources.map((source) => [source.name, source]));
  const quiet = options.quiet ?? false;
  const services = options.services ?? { messages: true, email: true };
  const log = (level: "info" | "error", msg: string, fields?: Record<string, unknown>) => {
    if (!quiet) logEvent(level, msg, fields);
  };

  const fetchHandler = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname;
    try {
      if (pathname === "/health" && request.method === "GET") {
        if (!authorizeApi(request, url, config.mail.authToken)) {
          return errorResponse("unauthorized", 401);
        }
        db.query("SELECT 1").get();
        return jsonResponse({
          status: "ok",
          database: "ok",
          sources: config.mail.sources.length,
        });
      }

      if (pathname === "/messages" && request.method === "GET") {
        if (!authorizeApi(request, url, config.mail.authToken)) {
          return errorResponse("unauthorized", 401);
        }
        let query: MessageListQuery;
        try {
          query = parseListQuery(url);
        } catch (error) {
          return errorResponse(errorMessage(error), 400);
        }
        try {
          const result: MessageListResponse = listMessages(db, query);
          return jsonResponse(result);
        } catch (error) {
          return errorResponse(errorMessage(error), 400);
        }
      }

      const messageMatch = /^\/messages\/(\d+)$/.exec(pathname);
      if (messageMatch && request.method === "GET") {
        if (!authorizeApi(request, url, config.mail.authToken)) {
          return errorResponse("unauthorized", 401);
        }
        const id = Number(messageMatch[1]);
        const message = getMessage(db, id);
        if (!message) return errorResponse("message not found", 404);
        return jsonResponse(message);
      }

      const hookMatch = /^\/api\/hooks\/sms\/([^/]+)$/.exec(pathname);
      if (hookMatch && !services.messages && request.method === "POST") {
        return errorResponse("message ingestion disabled", 404);
      }
      if (hookMatch && request.method === "POST") {
        const sourceName = decodeURIComponent(hookMatch[1] as string);
        const source = sources.get(sourceName);
        if (!source) return errorResponse("unknown source", 404);
        const providedToken = extractRequestToken(request, url);
        if (!providedToken || !tokensEqual(source.token, providedToken)) {
          return errorResponse("unauthorized", 401);
        }
        const declaredLength = Number(request.headers.get("content-length") ?? "0");
        if (Number.isFinite(declaredLength) && declaredLength > 1024 * 1024) {
          return errorResponse("payload too large", 413);
        }
        const rawBody = await request.text();
        const parsed = parseWebhookPayload(
          source,
          rawBody,
          request.headers.get("content-type"),
          request.headers,
        );
        const result = insertMessage(db, source.name, parsed.message);
        log("info", "message ingested", {
          source: source.name,
          id: result.id,
          deduped: result.deduped,
          country: source.country,
        });
        return jsonResponse(
          { ok: true, id: result.id, deduped: result.deduped },
          result.deduped ? 200 : 201,
        );
      }

      if (pathname === "/health" || pathname === "/messages" || messageMatch) {
        return errorResponse("method not allowed", 405);
      }
      if (hookMatch) {
        return errorResponse("method not allowed", 405);
      }
      return errorResponse("not found", 404);
    } catch (error) {
      if (error instanceof PayloadError) {
        return errorResponse(error.message, 400);
      }
      log("error", "request failed", {
        path: pathname,
        method: request.method,
        error: errorMessage(error),
      });
      return errorResponse("internal server error", 500);
    }
  };

  const port = options.port ?? config.mail.listen.port;
  const server = Bun.serve({
    hostname: config.mail.listen.host,
    port,
    fetch: fetchHandler,
    error(error) {
      log("error", "server error", { error: errorMessage(error) });
      return errorResponse("internal server error", 500);
    },
  });
  const url = `http://${server.hostname}:${server.port}`;
  log("info", "mail server listening", {
    url,
    database: config.mail.databasePath,
    sources: config.mail.sources.length,
    accounts: config.mail.accounts.length,
    services: [services.messages ? "messages" : null, services.email ? "email" : null].filter(
      Boolean,
    ),
  });

  const syncStops: Array<() => void> = [];
  for (const account of services.email ? config.mail.accounts : []) {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let active: AbortController | null = null;
    const run = async () => {
      if (stopped) return;
      active = new AbortController();
      try {
        if (!getEmailSettings(db)) {
          log("error", "imap sync skipped", {
            account: account.name,
            error: "email store not initialized",
          });
        } else {
          await syncImapAccounts(db, [account], {
            signal: active.signal,
            logger: (event) =>
              log(event.level, event.msg, { account: account.name, ...event.fields }),
          });
        }
      } catch (error) {
        log("error", "imap sync failed", { account: account.name, error: errorMessage(error) });
      } finally {
        active = null;
        if (!stopped) {
          timer = setTimeout(() => {
            void run();
          }, account.pollIntervalSeconds * 1000);
        }
      }
    };
    syncStops.push(() => {
      stopped = true;
      if (timer) clearTimeout(timer);
      active?.abort();
    });
    void run();
  }

  return {
    server,
    db,
    url,
    stop: () => {
      for (const stop of syncStops) stop();
      server.stop(true);
      db.close();
    },
  };
}

function authorizeApi(request: Request, url: URL, expected: string | undefined): boolean {
  if (!expected) return true;
  const token = extractRequestToken(request, url);
  return token !== undefined && tokensEqual(expected, token);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
