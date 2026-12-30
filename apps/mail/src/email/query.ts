import type { Database } from "bun:sqlite";
import {
  DEFAULT_SEARCH_FIELDS,
  FIELD_BY_NAME,
  FIELD_BY_SHORT,
  FLAG_BY_NAME,
  FLAG_BY_SHORT,
  resolveField,
  type FieldDefinition,
} from "./fields";
import { getEmailRowById, rowToDocument, type EmailDocument, type EmailRow } from "./store";

export class EmailQueryError extends Error {}

export type EmailQueryNode =
  | {
      type: "term";
      field?: string;
      value: string;
      quoted: boolean;
      regex: boolean;
      wildcard: boolean;
    }
  | { type: "not"; child: EmailQueryNode }
  | { type: "and" | "or" | "xor"; left: EmailQueryNode; right: EmailQueryNode };

interface TokenBase {
  line: number;
}
type Token =
  | (TokenBase & { kind: "lparen" | "rparen" })
  | (TokenBase & { kind: "op"; value: "and" | "or" | "xor" | "not" })
  | (TokenBase & {
      kind: "term";
      field?: string;
      value: string;
      quoted: boolean;
      regex: boolean;
      wildcard: boolean;
    });

const OPERATORS = new Set(["and", "or", "xor", "not"]);

function isRegexToken(input: string, start: number): boolean {
  let end = start;
  while (end < input.length && !/[\s()]/.test(input[end] as string)) end += 1;
  const chunk = input.slice(start, end);
  return chunk.length >= 2 && chunk.endsWith("/") && !chunk.slice(1, -1).includes("/")
    ? true
    : chunk.length >= 2 && chunk.endsWith("/");
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < input.length) {
    const char = input[index] as string;
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === "(") {
      tokens.push({ kind: "lparen", line: 1 });
      index += 1;
      continue;
    }
    if (char === ")") {
      tokens.push({ kind: "rparen", line: 1 });
      index += 1;
      continue;
    }

    let field: string | undefined;
    const fieldMatch = /^([A-Za-z][A-Za-z0-9_-]*):/.exec(input.slice(index));
    if (fieldMatch) {
      field = fieldMatch[1] as string;
      index += fieldMatch[0].length;
    } else {
      // bare operator word
      const rest = input.slice(index);
      const opMatch = /^([A-Za-z]+)(?=$|[\s()])/.exec(rest);
      if (opMatch && OPERATORS.has((opMatch[1] as string).toLowerCase())) {
        tokens.push({
          kind: "op",
          value: (opMatch[1] as string).toLowerCase() as "and" | "or" | "xor" | "not",
          line: 1,
        });
        index += opMatch[0].length;
        continue;
      }
    }

    let quoted = false;
    let regex = false;
    let wildcard = false;
    let value = "";

    if (index >= input.length) {
      throw new EmailQueryError(`expected value after field: ${field}`);
    }
    if (input[index] === '"') {
      quoted = true;
      index += 1;
      let closed = false;
      while (index < input.length) {
        const c = input[index] as string;
        if (c === "\\" && index + 1 < input.length) {
          value += input[index + 1] as string;
          index += 2;
          continue;
        }
        if (c === '"') {
          index += 1;
          closed = true;
          break;
        }
        value += c;
        index += 1;
      }
      if (!closed) throw new EmailQueryError("unterminated quoted string");
    } else if (input[index] === "/" && isRegexToken(input, index)) {
      regex = true;
      index += 1;
      let closed = false;
      while (index < input.length) {
        const c = input[index] as string;
        if (/\s/.test(c)) throw new EmailQueryError("whitespace in regular expression");
        if (c === "/") {
          index += 1;
          closed = true;
          break;
        }
        value += c;
        index += 1;
      }
      if (!closed) throw new EmailQueryError("unterminated regular expression");
    } else {
      const start = index;
      while (index < input.length) {
        const c = input[index] as string;
        if (/\s/.test(c) || c === "(" || c === ")") break;
        index += 1;
      }
      value = input.slice(start, index);
      if (value.endsWith("*")) {
        wildcard = true;
        value = value.slice(0, -1);
      }
    }
    if (!value) {
      if (field) throw new EmailQueryError(`missing value for field: ${field}`);
      throw new EmailQueryError("empty query term");
    }
    tokens.push({ kind: "term", field, value, quoted, regex, wildcard, line: 1 });
  }
  return tokens;
}

class QueryParser {
  private tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const token = this.tokens[this.pos];
    if (!token) throw new EmailQueryError("unexpected end of query");
    this.pos += 1;
    return token;
  }

  parse(): EmailQueryNode | null {
    if (this.tokens.length === 0) return null;
    const node = this.parseOr();
    if (this.pos < this.tokens.length) {
      throw new EmailQueryError("unexpected token in query");
    }
    return node;
  }

  private parseOr(): EmailQueryNode {
    let left = this.parseXor();
    while (true) {
      const token = this.peek();
      if (token?.kind === "op" && token.value === "or") {
        this.consume();
        const right = this.parseXor();
        left = { type: "or", left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseXor(): EmailQueryNode {
    let left = this.parseAnd();
    while (true) {
      const token = this.peek();
      if (token?.kind === "op" && token.value === "xor") {
        this.consume();
        const right = this.parseAnd();
        left = { type: "xor", left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private startsPrimary(token: Token | undefined): boolean {
    if (!token) return false;
    if (token.kind === "term" || token.kind === "lparen") return true;
    return token.kind === "op" && token.value === "not";
  }

  private parseAnd(): EmailQueryNode {
    let left = this.parseNot();
    while (true) {
      const token = this.peek();
      if (token?.kind === "op" && token.value === "and") {
        this.consume();
        const right = this.parseNot();
        left = { type: "and", left, right };
      } else if (this.startsPrimary(token)) {
        const right = this.parseNot();
        left = { type: "and", left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseNot(): EmailQueryNode {
    const token = this.peek();
    if (token?.kind === "op" && token.value === "not") {
      this.consume();
      return { type: "not", child: this.parseNot() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): EmailQueryNode {
    const token = this.consume();
    if (token.kind === "lparen") {
      const node = this.parseOr();
      const close = this.peek();
      if (!close || close.kind !== "rparen")
        throw new EmailQueryError("missing closing parenthesis");
      this.consume();
      return node;
    }
    if (token.kind === "term") {
      return {
        type: "term",
        field: token.field,
        value: token.value,
        quoted: token.quoted,
        regex: token.regex,
        wildcard: token.wildcard,
      };
    }
    throw new EmailQueryError("unexpected operator");
  }
}

export function parseEmailQuery(input: string): EmailQueryNode | null {
  return new QueryParser(tokenize(input)).parse();
}

export function queryNodeToString(node: EmailQueryNode | null): string {
  if (!node) return "(and)";
  switch (node.type) {
    case "term": {
      const field = node.field ? `${node.field}:` : "";
      let value = node.value;
      if (node.regex) value = `/${node.value}/`;
      else if (node.quoted) value = JSON.stringify(node.value);
      else if (node.wildcard) value = `${node.value}*`;
      return `(${field}${value})`;
    }
    case "not":
      return `(not ${queryNodeToString(node.child)})`;
    default:
      return `(${node.type} ${queryNodeToString(node.left)} ${queryNodeToString(node.right)})`;
  }
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function likeValue(value: string, wildcard: boolean): string {
  if (!wildcard) return `%${escapeLike(value)}%`;
  // mu only supports trailing wildcard; convert * to % and escape the rest
  return `%${escapeLike(value)}%`;
}

class SqlBuilder {
  params: (string | number)[] = [];
  addParam(value: string | number): string {
    this.params.push(value);
    return "?";
  }
  textMatch(column: string, term: Extract<EmailQueryNode, { type: "term" }>): string {
    if (term.regex) return `${column} REGEXP ${this.addParam(term.value)}`;
    return `${column} LIKE ${this.addParam(likeValue(term.value, term.wildcard))} ESCAPE '\\'`;
  }
}

function flagCondition(value: string): string | null {
  const normalized = value.toLowerCase();
  const flag =
    FLAG_BY_NAME.get(normalized) ?? FLAG_BY_SHORT.get(value) ?? FLAG_BY_SHORT.get(normalized);
  if (!flag) return null;
  const map: Record<string, string> = {
    draft: "m.maildir_flags LIKE '%D%'",
    flagged: "m.maildir_flags LIKE '%F%'",
    passed: "m.maildir_flags LIKE '%P%'",
    replied: "m.maildir_flags LIKE '%R%'",
    seen: "m.maildir_flags LIKE '%S%'",
    trashed: "m.maildir_flags LIKE '%T%'",
    new: "m.is_new = 1",
    signed: "m.is_signed = 1",
    encrypted: "m.is_encrypted = 1",
    attach: "m.has_attachment = 1",
    unread: "(m.is_new = 1 OR m.maildir_flags NOT LIKE '%S%')",
    list: "m.is_list = 1",
    personal: "m.is_personal = 1",
    calendar: "m.is_calendar = 1",
  };
  return map[flag.name] ?? null;
}

function parseDateBound(raw: string, isEnd: boolean): number {
  const value = raw.trim();
  if (!value) throw new EmailQueryError("empty date bound");
  if (value === "now") return Date.now();
  if (value === "today") {
    const now = new Date();
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      isEnd ? 23 : 0,
      isEnd ? 59 : 0,
      isEnd ? 59 : 0,
      isEnd ? 999 : 0,
    ).getTime();
  }
  const relative = /^(\d+)([sMhdwmy])$/.exec(value);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2] as string;
    const now = new Date();
    switch (unit) {
      case "s":
        return now.getTime() - amount * 1000;
      case "M":
        return now.getTime() - amount * 60 * 1000;
      case "h":
        return now.getTime() - amount * 3600 * 1000;
      case "d":
        return now.getTime() - amount * 86400 * 1000;
      case "w":
        return now.getTime() - amount * 7 * 86400 * 1000;
      case "m":
        now.setMonth(now.getMonth() - amount);
        return now.getTime();
      case "y":
        now.setFullYear(now.getFullYear() - amount);
        return now.getTime();
      default:
        break;
    }
  }
  const digits = value.replace(/[^0-9]/g, "");
  if (digits.length < 4 || digits.length > 14) throw new EmailQueryError(`invalid date: ${raw}`);
  const parts = {
    year: Number(digits.slice(0, 4)),
    month: digits.length >= 6 ? Number(digits.slice(4, 6)) : undefined,
    day: digits.length >= 8 ? Number(digits.slice(6, 8)) : undefined,
    hour: digits.length >= 10 ? Number(digits.slice(8, 10)) : undefined,
    minute: digits.length >= 12 ? Number(digits.slice(10, 12)) : undefined,
    second: digits.length >= 14 ? Number(digits.slice(12, 14)) : undefined,
  };
  const year = parts.year;
  const month = parts.month ?? (isEnd ? 12 : 1);
  let day = parts.day ?? 1;
  if (parts.day === undefined && isEnd) {
    day = new Date(year, month, 0).getDate();
  }
  const hour = parts.hour ?? (isEnd ? 23 : 0);
  const minute = parts.minute ?? (isEnd ? 59 : 0);
  const second = parts.second ?? (isEnd ? 59 : 0);
  const ms = isEnd ? 999 : 0;
  const date = new Date(year, month - 1, day, hour, minute, second, ms);
  if (Number.isNaN(date.getTime())) throw new EmailQueryError(`invalid date: ${raw}`);
  return date.getTime();
}

function parseRange(value: string): { from?: string; to?: string } {
  const parts = value.split("..");
  if (parts.length > 2) throw new EmailQueryError(`invalid range: ${value}`);
  if (parts.length === 1) return { from: value, to: value };
  return { from: parts[0] || undefined, to: parts[1] || undefined };
}

function parseSizeBound(raw: string): number {
  const match = /^(\d+(?:\.\d+)?)([bkmg]?)$/i.exec(raw.trim());
  if (!match) throw new EmailQueryError(`invalid size: ${raw}`);
  const amount = Number(match[1]);
  const unit = (match[2] ?? "b").toLowerCase();
  const multiplier = unit === "k" ? 1024 : unit === "m" ? 1024 ** 2 : unit === "g" ? 1024 ** 3 : 1;
  return Math.round(amount * multiplier);
}

function normalizeField(fieldName: string | undefined): FieldDefinition | null {
  if (!fieldName) return null;
  const field = resolveField(fieldName) ?? FIELD_BY_SHORT.get(fieldName);
  if (!field) throw new EmailQueryError(`unknown field: ${fieldName}`);
  return field;
}

function termToSql(term: Extract<EmailQueryNode, { type: "term" }>, builder: SqlBuilder): string {
  const field = normalizeField(term.field);
  if (!field) {
    const parts = DEFAULT_SEARCH_FIELDS.map((column) => builder.textMatch(`m.${column}`, term));
    return `(${parts.join(" OR ")})`;
  }

  if (field.name === "flags") {
    const condition = flagCondition(term.value);
    if (!condition) throw new EmailQueryError(`unknown flag: ${term.value}`);
    return condition;
  }

  if (
    field.name === "label" ||
    field.name === "labels" ||
    field.name === "tags" ||
    field.name === "tag"
  ) {
    const condition = term.regex
      ? `l.name REGEXP ${builder.addParam(term.value)}`
      : `l.name LIKE ${builder.addParam(likeValue(term.value, term.wildcard))} ESCAPE '\\'`;
    return `EXISTS (SELECT 1 FROM email_message_labels ml JOIN email_labels l ON l.id = ml.label_id WHERE ml.message_id = m.id AND ${condition})`;
  }

  if (field.name === "file" || field.name === "mime") {
    const column = field.name === "file" ? "p.filename" : "p.mime_type";
    const condition = term.regex
      ? `${column} REGEXP ${builder.addParam(term.value)}`
      : `${column} LIKE ${builder.addParam(likeValue(term.value, term.wildcard))} ESCAPE '\\'`;
    return `EXISTS (SELECT 1 FROM email_parts p WHERE p.message_id = m.id AND p.is_attachment = 1 AND ${condition})`;
  }

  if (field.name === "size") {
    const range = parseRange(term.value);
    const parts: string[] = [];
    if (range.from) parts.push(`m.size >= ${builder.addParam(parseSizeBound(range.from))}`);
    if (range.to) parts.push(`m.size <= ${builder.addParam(parseSizeBound(range.to))}`);
    return parts.length ? `(${parts.join(" AND ")})` : "1 = 1";
  }

  if (field.name === "date" || field.name === "changed") {
    const range = parseRange(term.value);
    const column = field.name === "date" ? "m.date_ms" : "m.ctime_ms";
    const parts: string[] = [];
    if (range.from)
      parts.push(`${column} >= ${builder.addParam(parseDateBound(range.from, false))}`);
    if (range.to) parts.push(`${column} <= ${builder.addParam(parseDateBound(range.to, true))}`);
    return parts.length ? `(${parts.join(" AND ")})` : "1 = 1";
  }

  if (field.name === "message-id") {
    const value = term.value.replace(/^<|>$/g, "");
    if (term.regex) return `m.message_id REGEXP ${builder.addParam(term.value)}`;
    return `m.message_id = ${builder.addParam(value)}`;
  }

  if (field.name === "path") {
    if (term.regex) return `m.path REGEXP ${builder.addParam(term.value)}`;
    return `m.path = ${builder.addParam(term.value)}`;
  }

  if (field.name === "maildir") {
    if (term.regex) return `m.maildir REGEXP ${builder.addParam(term.value)}`;
    return `m.maildir = ${builder.addParam(term.value)}`;
  }

  if (field.name === "thread") {
    if (term.regex) return `m.thread_id REGEXP ${builder.addParam(term.value)}`;
    return `m.thread_id = ${builder.addParam(term.value)}`;
  }

  if (field.name === "priority") {
    return `lower(m.priority) = lower(${builder.addParam(term.value)})`;
  }

  const columnMap: Record<string, string> = {
    subject: "m.subject",
    body: "m.body",
    from: "m.from_text",
    to: "m.to_text",
    cc: "m.cc_text",
    bcc: "m.bcc_text",
    embed: "m.embed",
    list: "m.list_id",
    references: "m.references_text",
    language: "m.language",
  };
  const column = columnMap[field.name];
  if (!column) throw new EmailQueryError(`unsupported field: ${field.name}`);
  return builder.textMatch(column, term);
}

function nodeToSql(node: EmailQueryNode, builder: SqlBuilder): string {
  switch (node.type) {
    case "term":
      return termToSql(node, builder);
    case "not":
      return `NOT (${nodeToSql(node.child, builder)})`;
    case "and":
      return `(${nodeToSql(node.left, builder)} AND ${nodeToSql(node.right, builder)})`;
    case "or":
      return `(${nodeToSql(node.left, builder)} OR ${nodeToSql(node.right, builder)})`;
    case "xor":
      return `((${nodeToSql(node.left, builder)} OR ${nodeToSql(node.right, builder)}) AND NOT (${nodeToSql(node.left, builder)} AND ${nodeToSql(node.right, builder)}))`;
    default:
      throw new EmailQueryError("invalid query node");
  }
}

export interface EmailFindOptions {
  sortfield?: string;
  reverse?: boolean;
  maxnum?: number;
  skipDups?: boolean;
  includeRelated?: boolean;
  after?: number;
}

export interface EmailFindResult {
  items: EmailDocument[];
  parsedQuery: string;
  sql: string;
}

function sortColumn(sortfield: string | undefined): string {
  if (!sortfield) return "COALESCE(m.date_ms, m.mtime_ms)";
  const field = resolveField(sortfield) ?? FIELD_BY_SHORT.get(sortfield);
  if (!field) throw new EmailQueryError(`unknown sort field: ${sortfield}`);
  switch (field.name) {
    case "date":
      return "COALESCE(m.date_ms, m.mtime_ms)";
    case "changed":
      return "m.ctime_ms";
    case "size":
      return "m.size";
    case "from":
      return "m.from_text COLLATE NOCASE";
    case "to":
      return "m.to_text COLLATE NOCASE";
    case "cc":
      return "m.cc_text COLLATE NOCASE";
    case "bcc":
      return "m.bcc_text COLLATE NOCASE";
    case "subject":
      return "m.subject COLLATE NOCASE";
    case "maildir":
      return "m.maildir COLLATE NOCASE";
    case "message-id":
      return "m.message_id COLLATE NOCASE";
    case "priority":
      return "m.priority COLLATE NOCASE";
    case "path":
      return "m.path COLLATE NOCASE";
    case "labels":
    case "tags":
      return "m.id";
    case "thread":
      return "m.thread_id COLLATE NOCASE";
    default:
      return `m.${field.name}`;
  }
}

function ensureRegexpFunction(db: Database): void {
  db.function("regexp", { deterministic: true }, (pattern: unknown, value: unknown) => {
    if (value === null || value === undefined) return 0;
    try {
      return new RegExp(String(pattern), "i").test(String(value)) ? 1 : 0;
    } catch {
      return 0;
    }
  });
}

export function findEmailMessages(
  db: Database,
  query: string,
  options: EmailFindOptions = {},
  bookmarkQuery?: string,
): EmailFindResult {
  ensureRegexpFunction(db);
  const combined = [bookmarkQuery, query].filter((part) => part && part.trim()).join(" ");
  const ast = parseEmailQuery(combined);
  const builder = new SqlBuilder();
  const conditions: string[] = [];
  if (ast) {
    conditions.push(nodeToSql(ast, builder));
  }
  if (options.after !== undefined) {
    conditions.push(`m.ctime_ms >= ${builder.addParam(options.after * 1000)}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const order = sortColumn(options.sortfield);
  const direction = options.reverse ? "DESC" : "ASC";
  const limitSql =
    options.maxnum !== undefined && options.maxnum > 0
      ? ` LIMIT ${builder.addParam(options.maxnum)}`
      : "";
  const sql = `SELECT m.id FROM email_messages m ${where} ORDER BY ${order} ${direction}${limitSql}`;
  const rows = db.query<{ id: number }, (string | number)[]>(sql).all(...builder.params);
  let ids = rows.map((row) => row.id);

  if (options.includeRelated && ids.length > 0) {
    const threadIds = new Set<string>();
    for (const id of ids) {
      const row = getEmailRowById(db, id);
      if (row?.thread_id) threadIds.add(row.thread_id);
    }
    if (threadIds.size > 0) {
      const placeholders = [...threadIds].map(() => "?").join(",");
      const related = db
        .query<{ id: number }, string[]>(
          `SELECT m.id FROM email_messages m WHERE m.thread_id IN (${placeholders}) ORDER BY ${order} ${direction}`,
        )
        .all(...threadIds);
      ids = [...new Set([...ids, ...related.map((row) => row.id)])];
      ids.sort((a, b) => (options.reverse ? b - a : a - b));
    }
  }

  if (options.skipDups) {
    const seen = new Set<string>();
    const filtered: number[] = [];
    for (const id of ids) {
      const row = getEmailRowById(db, id);
      if (!row) continue;
      const key = row.message_id ?? `path:${row.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      filtered.push(id);
    }
    ids = filtered;
  }

  const items: EmailDocument[] = [];
  for (const id of ids) {
    const row = db.query<EmailRow, [number]>("SELECT * FROM email_messages WHERE id = ?").get(id);
    if (row) items.push(rowToDocument(db, row));
  }
  return { items, parsedQuery: queryNodeToString(ast), sql };
}

export function fieldHelpRows(): Array<{ field: FieldDefinition; short: string }> {
  return [...FIELD_BY_NAME.values()]
    .filter((field, index, array) => array.findIndex((item) => item.name === field.name) === index)
    .map((field) => ({ field, short: field.short ?? "" }));
}
