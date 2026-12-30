import type { Database } from "bun:sqlite";
import { getContacts, type ContactRow } from "./store";

export type CfindFormat =
  | "plain"
  | "mutt-alias"
  | "mutt-ab"
  | "wl"
  | "org-contact"
  | "bbdb"
  | "csv"
  | "json";

export interface CfindOptions {
  format?: CfindFormat;
  personal?: boolean;
  after?: number;
  maxnum?: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function guessNames(name: string): [string, string] {
  if (!name) return ["", ""];
  const index = name.lastIndexOf(" ");
  if (index < 0) return [name, ""];
  return [name.slice(0, index), name.slice(index + 1)];
}

function cleanupNick(value: string): string {
  return value.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\s]/g, "");
}

function nextNick(contact: ContactRow, nicks: Map<string, number>): string {
  let nick: string;
  if (!contact.name) {
    const at = contact.email.indexOf("@");
    nick = at < 0 ? contact.email : contact.email.slice(0, at);
  } else {
    const [first, last] = guessNames(contact.name);
    if (!last) nick = first;
    else {
      const initial = Array.from(last)[0] ?? "";
      nick = initial ? `${first}${initial}` : first;
    }
  }
  nick = cleanupNick(nick);
  const count = nicks.get(nick);
  if (count === undefined) {
    nicks.set(nick, 1);
    return nick;
  }
  nicks.set(nick, count + 1);
  nick = `${nick}${count + 1}`;
  return nick;
}

function csvQuote(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

function quoteAlways(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function formatDateTime(seconds: number): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function formatIso(seconds: number): string {
  if (!seconds) return "1970-01-01T00:00:00Z";
  return `${new Date(seconds * 1000).toISOString().slice(0, 19)}Z`;
}

export function findContacts(
  db: Database,
  pattern: string | undefined,
  options: CfindOptions = {},
): { text: string; count: number } {
  const format = options.format ?? "plain";
  let contacts = getContacts(db);
  if (options.personal) contacts = contacts.filter((contact) => Boolean(contact.personal));
  if (options.after !== undefined)
    contacts = contacts.filter((contact) => contact.last_seen >= options.after!);
  if (pattern) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "i");
    } catch {
      regex = new RegExp(escapeRegExp(pattern), "i");
    }
    contacts = contacts.filter((contact) => regex.test(contact.name) || regex.test(contact.email));
  }
  if (options.maxnum !== undefined && options.maxnum > 0)
    contacts = contacts.slice(0, options.maxnum);

  const lines: string[] = [];
  const nicks = new Map<string, number>();
  if (format === "json") {
    const payload = contacts.map((contact) => ({
      email: contact.email,
      name: contact.name || null,
      display: contact.display,
      "last-seen": contact.last_seen,
      "last-seen-iso": formatIso(contact.last_seen),
      personal: Boolean(contact.personal),
      frequency: contact.frequency,
    }));
    return { text: JSON.stringify(payload, null, 2), count: contacts.length };
  }
  if (format === "bbdb") {
    lines.push(";; -*-coding: utf-8-emacs;-*-", ";;; file-version: 6");
  }
  if (format === "mutt-ab") {
    lines.push("Matching addresses in the mu database:");
  }
  for (const contact of contacts) {
    switch (format) {
      case "plain":
        lines.push(`${contact.name}${contact.name ? " " : ""}${contact.email}`);
        break;
      case "mutt-alias": {
        const nick = nextNick(contact, nicks);
        lines.push(`alias ${nick} ${contact.name} <${contact.email}>`);
        break;
      }
      case "mutt-ab":
        lines.push(`${contact.email}\t${contact.name}\t`);
        break;
      case "wl": {
        if (!contact.name) break;
        const nick = nextNick(contact, nicks);
        lines.push(`${contact.email} "${nick}" "${contact.name}"`);
        break;
      }
      case "org-contact":
        if (!contact.name) break;
        lines.push(`* ${contact.name}`, ":PROPERTIES:", `:EMAIL: ${contact.email}`, ":END:", "");
        break;
      case "bbdb": {
        const [first, last] = guessNames(contact.name);
        const now = formatDateTime(Math.floor(Date.now() / 1000));
        const stamp = formatDateTime(contact.last_seen);
        lines.push(
          `["${first}" "${last}" nil nil nil nil ("${contact.email}") ((creation-date . "${now}") (time-stamp . "${stamp}")) nil]`,
        );
        break;
      }
      case "csv":
        lines.push(`${csvQuote(contact.name)},${quoteAlways(contact.email)}`);
        break;
      default:
        break;
    }
  }
  return { text: lines.join("\n"), count: contacts.length };
}
