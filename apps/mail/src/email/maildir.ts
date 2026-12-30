import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";

export interface MaildirFile {
  path: string;
  folderAbs: string;
  maildir: string;
  subdir: "cur" | "new";
  filename: string;
  basename: string;
  flags: string;
  isNew: boolean;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export interface MaildirFolderInfo {
  maildir: string;
  absPath: string;
  mtimeMs: number;
  skippedNoUpdate: boolean;
}

export interface ScanResult {
  files: MaildirFile[];
  folders: MaildirFolderInfo[];
  skippedDirs: string[];
}

const MAILDIR_SUFFIX = /(?::2,|!2,|;2,)([A-Za-z]*)$/;

export function parseMaildirFilename(filename: string): {
  basename: string;
  flags: string;
  isNew: boolean;
} {
  const match = MAILDIR_SUFFIX.exec(filename);
  if (!match) {
    return { basename: filename, flags: "", isNew: false };
  }
  const flags = (match[1] ?? "").replace(/[^DFPRST]/g, "");
  return {
    basename: filename.slice(0, match.index),
    flags: sortFlags(flags),
    isNew: false,
  };
}

export function sortFlags(flags: string): string {
  const unique = new Set(flags.split("").filter((char) => /[A-Za-z]/.test(char)));
  return [...unique].sort().join("");
}

export function maildirFileName(basename: string, flags: string, isNew: boolean): string {
  if (isNew) return basename;
  return `${basename}:2,${sortFlags(flags)}`;
}

export function maildirRelative(root: string, folderAbs: string): string {
  const rel = path.relative(root, folderAbs).split(path.sep).join("/");
  if (!rel || rel === ".") return "/";
  return `/${rel}`;
}

export function maildirAbsolute(root: string, maildir: string): string {
  const clean = maildir.replace(/^\/+/, "");
  return clean ? path.join(root, clean) : root;
}

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function looksLikeMaildir(dir: string): boolean {
  return isDirectory(path.join(dir, "cur")) && isDirectory(path.join(dir, "new"));
}

function readFlagsFromFilename(filename: string): { basename: string; flags: string } {
  const parsed = parseMaildirFilename(filename);
  return { basename: parsed.basename, flags: parsed.flags };
}

export function scanMaildir(root: string, options: { skipNoUpdate?: boolean } = {}): ScanResult {
  const result: ScanResult = { files: [], folders: [], skippedDirs: [] };
  const resolvedRoot = path.resolve(root);
  if (!isDirectory(resolvedRoot)) {
    throw new Error(`maildir root does not exist or is not a directory: ${root}`);
  }
  const visited = new Set<string>();

  const scanFile = (
    folderAbs: string,
    maildir: string,
    subdir: "cur" | "new",
    filename: string,
  ) => {
    if (filename.startsWith(".")) return;
    const filePath = path.join(folderAbs, subdir, filename);
    let stat;
    try {
      stat = statSync(filePath);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    const { basename, flags } = readFlagsFromFilename(filename);
    result.files.push({
      path: filePath,
      folderAbs,
      maildir,
      subdir,
      filename,
      basename,
      flags: subdir === "new" ? "" : flags,
      isNew: subdir === "new",
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      ctimeMs: Math.round(stat.ctimeMs),
    });
  };

  const walk = (dir: string) => {
    let real: string;
    try {
      real = realpathSync(dir);
    } catch {
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);

    if (existsSync(path.join(dir, ".noindex"))) {
      result.skippedDirs.push(dir);
      return;
    }
    const noUpdate = existsSync(path.join(dir, ".noupdate"));
    if (noUpdate && options.skipNoUpdate) {
      result.skippedDirs.push(dir);
      return;
    }

    const maildir = maildirRelative(resolvedRoot, dir);
    let isMaildir = looksLikeMaildir(dir);
    if (isMaildir) {
      let mtimeMs = 0;
      try {
        mtimeMs = Math.round(statSync(dir).mtimeMs);
      } catch {
        // ignore
      }
      result.folders.push({
        maildir,
        absPath: dir,
        mtimeMs,
        skippedNoUpdate: noUpdate && Boolean(options.skipNoUpdate),
      });
      for (const subdir of ["cur", "new"] as const) {
        const subdirPath = path.join(dir, subdir);
        let entries: string[];
        try {
          entries = readdirSync(subdirPath);
        } catch {
          continue;
        }
        for (const filename of entries) {
          scanFile(dir, maildir, subdir, filename);
        }
      }
    }

    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "." || entry === "..") continue;
      if (isMaildir && (entry === "cur" || entry === "new" || entry === "tmp")) continue;
      if (entry.startsWith(".")) continue;
      if (entry === "tmp") continue;
      const child = path.join(dir, entry);
      try {
        if (
          lstatSync(child).isDirectory() ||
          (lstatSync(child).isSymbolicLink() && isDirectory(child))
        ) {
          walk(child);
        }
      } catch {
        // unreadable entry
      }
    }
    void isMaildir;
  };

  walk(resolvedRoot);
  return result;
}

export function createMaildir(dir: string, mode = 0o755): void {
  const target = path.resolve(dir);
  if (existsSync(target)) {
    throw new Error(`maildir already exists: ${target}`);
  }
  mkdirSync(target, { recursive: false, mode });
  chmodSync(target, mode);
  mkdirSync(path.join(target, "cur"), { mode });
  mkdirSync(path.join(target, "new"), { mode });
  mkdirSync(path.join(target, "tmp"), { mode });
}

export function clearLinksInMaildir(dir: string): number {
  let removed = 0;
  for (const subdir of ["cur", "new"]) {
    const subdirPath = path.join(dir, subdir);
    if (!isDirectory(subdirPath)) continue;
    for (const entry of readdirSync(subdirPath)) {
      const full = path.join(subdirPath, entry);
      try {
        if (lstatSync(full).isSymbolicLink()) {
          unlinkSync(full);
          removed += 1;
        }
      } catch {
        // ignore
      }
    }
  }
  return removed;
}
