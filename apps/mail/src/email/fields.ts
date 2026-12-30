export interface FieldDefinition {
  name: string;
  aliases: string[];
  short?: string;
  description: string;
  kind: "text" | "boolean" | "range" | "list";
  value: boolean;
}

export const FIELDS: FieldDefinition[] = [
  {
    name: "bcc",
    aliases: [],
    short: "h",
    description: "Blind carbon-copy recipient",
    kind: "text",
    value: true,
  },
  {
    name: "body",
    aliases: [],
    short: "b",
    description: "Message plain-text body",
    kind: "text",
    value: false,
  },
  {
    name: "cc",
    aliases: [],
    short: "c",
    description: "Carbon-copy recipient",
    kind: "text",
    value: true,
  },
  {
    name: "changed",
    aliases: [],
    short: "k",
    description: "Last change time",
    kind: "range",
    value: true,
  },
  {
    name: "date",
    aliases: [],
    short: "d",
    description: "Message date",
    kind: "range",
    value: true,
  },
  {
    name: "embed",
    aliases: ["embedded"],
    short: "e",
    description: "Embedded text",
    kind: "text",
    value: false,
  },
  {
    name: "file",
    aliases: [],
    short: "j",
    description: "Attachment file name",
    kind: "text",
    value: false,
  },
  {
    name: "flags",
    aliases: ["flag"],
    short: "g",
    description: "Message flags",
    kind: "list",
    value: true,
  },
  {
    name: "from",
    aliases: [],
    short: "f",
    description: "Message sender",
    kind: "text",
    value: true,
  },
  {
    name: "language",
    aliases: ["lang"],
    short: "a",
    description: "ISO 639-1 language code",
    kind: "text",
    value: true,
  },
  {
    name: "maildir",
    aliases: [],
    short: "m",
    description: "Logical mail folder path",
    kind: "text",
    value: true,
  },
  {
    name: "list",
    aliases: [],
    short: "v",
    description: "Mailing list (List-Id)",
    kind: "text",
    value: true,
  },
  {
    name: "message-id",
    aliases: ["msgid"],
    short: "i",
    description: "Message-Id",
    kind: "text",
    value: true,
  },
  {
    name: "mime",
    aliases: ["mime-type"],
    short: "y",
    description: "Attachment MIME-type",
    kind: "text",
    value: false,
  },
  {
    name: "path",
    aliases: [],
    short: "l",
    description: "Message reference (db://email/<id>)",
    kind: "text",
    value: true,
  },
  {
    name: "priority",
    aliases: ["prio"],
    short: "p",
    description: "Priority (low, normal, high)",
    kind: "text",
    value: true,
  },
  {
    name: "references",
    aliases: ["ref"],
    short: "r",
    description: "References to related messages",
    kind: "text",
    value: true,
  },
  {
    name: "size",
    aliases: [],
    short: "z",
    description: "Message size in bytes",
    kind: "range",
    value: true,
  },
  {
    name: "subject",
    aliases: [],
    short: "s",
    description: "Message subject",
    kind: "text",
    value: true,
  },
  {
    name: "tags",
    aliases: ["tag"],
    short: "x",
    description: "Message tags",
    kind: "list",
    value: true,
  },
  {
    name: "thread",
    aliases: [],
    short: "w",
    description: "Thread a message belongs to",
    kind: "text",
    value: true,
  },
  {
    name: "to",
    aliases: [],
    short: "t",
    description: "Message recipient",
    kind: "text",
    value: true,
  },
  {
    name: "labels",
    aliases: ["label"],
    short: "q",
    description: "Message label",
    kind: "list",
    value: true,
  },
];

export const FIELD_BY_NAME = new Map<string, FieldDefinition>();
export const FIELD_BY_SHORT = new Map<string, FieldDefinition>();
for (const field of FIELDS) {
  FIELD_BY_NAME.set(field.name, field);
  for (const alias of field.aliases) FIELD_BY_NAME.set(alias, field);
  if (field.short) FIELD_BY_SHORT.set(field.short, field);
}

export function resolveField(name: string): FieldDefinition | undefined {
  const normalized = name.toLowerCase();
  if (normalized === "tag") return FIELD_BY_NAME.get("tags");
  return FIELD_BY_NAME.get(normalized);
}

export const DEFAULT_SEARCH_FIELDS = [
  "subject",
  "from_text",
  "to_text",
  "cc_text",
  "bcc_text",
  "body",
  "embed",
] as const;

export interface FlagDefinition {
  name: string;
  short: string;
  description: string;
}

export const FLAGS: FlagDefinition[] = [
  { name: "draft", short: "D", description: "Draft (in progress)" },
  { name: "flagged", short: "F", description: "User-flagged" },
  { name: "passed", short: "P", description: "Forwarded message" },
  { name: "replied", short: "R", description: "Replied-to" },
  { name: "seen", short: "S", description: "Viewed at least once" },
  { name: "trashed", short: "T", description: "Marked for deletion" },
  { name: "new", short: "N", description: "New message" },
  { name: "signed", short: "z", description: "Cryptographically signed" },
  { name: "encrypted", short: "x", description: "Encrypted" },
  { name: "attach", short: "a", description: "Has at least one attachment" },
  { name: "unread", short: "u", description: "New or not seen message" },
  { name: "list", short: "l", description: "Mailing list message" },
  { name: "personal", short: "q", description: "Personal message" },
  { name: "calendar", short: "c", description: "Calendar invitation" },
];

export const FLAG_BY_NAME = new Map(FLAGS.map((flag) => [flag.name, flag]));
export const FLAG_BY_SHORT = new Map(FLAGS.map((flag) => [flag.short, flag]));

export const FILE_FLAG_LETTERS = ["D", "F", "P", "R", "S", "T"] as const;

export function formatFlags(flags: {
  maildirFlags: string;
  isNew: boolean;
  isSigned: boolean;
  isEncrypted: boolean;
  hasAttachment: boolean;
  isList: boolean;
  isPersonal: boolean;
  isCalendar: boolean;
}): string {
  const out: string[] = [];
  if (flags.isNew) out.push("N");
  for (const letter of FILE_FLAG_LETTERS) {
    if (flags.maildirFlags.includes(letter)) out.push(letter);
  }
  if (flags.isSigned) out.push("z");
  if (flags.isEncrypted) out.push("x");
  if (flags.hasAttachment) out.push("a");
  if (flags.isList) out.push("l");
  if (flags.isPersonal) out.push("q");
  if (flags.isCalendar) out.push("c");
  return out.join("");
}

export function sortFlags(flags: string): string {
  const unique = new Set(flags.split("").filter((char) => /[A-Za-z]/.test(char)));
  return [...unique].sort().join("");
}
