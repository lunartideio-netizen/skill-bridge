import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

export const DEFAULT_MAX_READ_BYTES = 512 * 1024; // 512 KiB

export interface SafeReadResult {
  content: string;
  byteSize: number;
  truncated: boolean;
  isBinary: boolean;
}

export function sha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function expandHome(p: string, homeDir = os.homedir()): string {
  if (p === '~') return homeDir;
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(homeDir, p.slice(2));
  }
  return p;
}

export function resolveGeminiHome(homeDir = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  if (env['GEMINI_HOME']) {
    return path.resolve(expandHome(env['GEMINI_HOME'], homeDir));
  }
  return path.join(homeDir, '.gemini');
}

export function normalizePosixPath(p: string): string {
  return p.split(path.sep).join('/');
}

export function isSamePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

export function isPathInside(childPath: string, parentDir: string): boolean {
  const rc = path.resolve(childPath);
  const rp = path.resolve(parentDir);
  if (process.platform === 'win32') {
    const lc = rc.toLowerCase();
    const lp = rp.toLowerCase();
    return lc === lp || lc.startsWith(lp.endsWith(path.sep) ? lp : `${lp}${path.sep}`);
  }
  return rc === rp || rc.startsWith(rp.endsWith(path.sep) ? rp : `${rp}${path.sep}`);
}

/**
 * Safely reads a regular UTF-8 text file using fstatSync(fd) (TOCTOU-safe),
 * rejecting FIFOs/pipes/directories and capping byte reads.
 */
export function safeReadText(
  filePath: string,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): SafeReadResult {
  const openFlags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NONBLOCK === 'number' ? fs.constants.O_NONBLOCK : 0);
  const fd = fs.openSync(filePath, openFlags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Not a regular file: ${filePath}`);
    }
    const byteSize = stat.size;
    const readLen = Math.min(byteSize, maxBytes);
    const buf = Buffer.alloc(readLen);
    const bytesRead = readLen > 0 ? fs.readSync(fd, buf, 0, readLen, 0) : 0;
    const slice = buf.subarray(0, bytesRead);
    const probeLen = Math.min(bytesRead, 8192);
    let isBinary = false;
    for (let i = 0; i < probeLen; i++) {
      if (slice[i] === 0) {
        isBinary = true;
        break;
      }
    }
    return {
      content: isBinary ? '' : slice.toString('utf8'),
      byteSize,
      truncated: byteSize > maxBytes,
      isBinary,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

export interface FileLockOptions {
  timeoutMs?: number;
  retryIntervalMs?: number;
  staleAfterMs?: number;
}

/**
 * Cross-platform exclusive file lock using O_CREAT | O_EXCL with token ownership
 * verification and safe dead-PID stale lock recovery (never steals from a live holder).
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T> | T,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const retryIntervalMs = options.retryIntervalMs ?? 40;
  const staleAfterMs = options.staleAfterMs ?? 30000;

  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const myToken = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;

  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        const payload = JSON.stringify({
          pid: process.pid,
          token: myToken,
          createdAt: Date.now(),
        });
        fs.writeSync(fd, payload, 0, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      break;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;

      // Inspect existing lock: only reap if holder PID is dead (or lock file is unreadable & ancient)
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const info = JSON.parse(raw) as { pid?: number; token?: string; createdAt?: number };
        const alive = info.pid ? isPidAlive(info.pid) : false;
        if (!alive) {
          // Atomic claim-to-reap via rename so two waiters cannot delete a newly acquired lock
          const tomb = `${lockPath}.reap.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
          try {
            fs.renameSync(lockPath, tomb);
            try {
              const verify = JSON.parse(fs.readFileSync(tomb, 'utf8')) as { token?: string };
              if (verify.token === info.token) {
                fs.unlinkSync(tomb);
              } else {
                // Unexpectedly moved someone else's lock; restore immediately
                try { fs.renameSync(tomb, lockPath); } catch { /* ignore */ }
              }
            } catch {
              try { fs.unlinkSync(tomb); } catch { /* ignore */ }
            }
          } catch {
            // Another waiter already reaped it
          }
          continue;
        }
      } catch {
        // Lock file may be mid-write or corrupted; only reap if older than staleAfterMs
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > staleAfterMs) {
            try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
            continue;
          }
        } catch {
          continue;
        }
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock: ${lockPath}`);
      }
      await new Promise((r) => setTimeout(r, retryIntervalMs));
    }
  }

  try {
    return await fn();
  } finally {
    // Verify token ownership before removing lock
    try {
      const raw = fs.readFileSync(lockPath, 'utf8');
      const info = JSON.parse(raw) as { token?: string };
      if (info.token === myToken) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // Ignore already-removed lock
    }
  }
}

export interface AtomicWriteOptions {
  backupDir?: string;
  maxBackups?: number;
  /** Internal hook for testing EXDEV/EPERM fallback */
  _renameFn?: typeof fs.renameSync;
}

/**
 * Atomic file write with Windows EPERM/EBUSY retry, cross-device EXDEV fallback,
 * and optional rotating backups.
 */
export function safeAtomicWrite(
  targetPath: string,
  content: string,
  options: AtomicWriteOptions = {},
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  if (options.backupDir && fs.existsSync(targetPath)) {
    fs.mkdirSync(options.backupDir, { recursive: true });
    const base = path.basename(targetPath);
    const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}`;
    const bakPath = path.join(options.backupDir, `${base}.${stamp}.bak`);
    fs.copyFileSync(targetPath, bakPath);

    const maxBackups = options.maxBackups ?? 10;
    const allBaks = fs
      .readdirSync(options.backupDir)
      .filter((f) => f.startsWith(`${base}.`) && f.endsWith('.bak'))
      .sort();
    while (allBaks.length > maxBackups) {
      const oldest = allBaks.shift();
      if (oldest) {
        try { fs.unlinkSync(path.join(options.backupDir, oldest)); } catch { /* ignore */ }
      }
    }
  }

  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`,
  );
  const renameFn = options._renameFn ?? fs.renameSync;

  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o644 });

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      renameFn(tmpPath, targetPath);
      return;
    } catch (err: unknown) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EXDEV' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        if (code !== 'EXDEV' && attempt < 2) {
          // Brief busy-wait retry for Windows antivirus/indexer locks
          const end = Date.now() + 20 * (attempt + 1);
          while (Date.now() < end) { /* spin */ }
          continue;
        }
        const expectedHash = sha256(content);
        fs.copyFileSync(tmpPath, targetPath);
        const actualHash = sha256(fs.readFileSync(targetPath));
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
        if (actualHash !== expectedHash) {
          throw new Error(`Atomic fallback verification failed for ${targetPath}`);
        }
        return;
      }
      break;
    }
  }

  try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  throw lastErr;
}

/**
 * Resilient JSON reader: if `targetPath` is corrupted/truncated on disk,
 * quarantines the bad file as `<name>.corrupt-<ts>` and automatically recovers
 * from the newest valid rotating backup in `backupDir` (if available).
 */
export function safeReadJsonWithBackup<T>(
  targetPath: string,
  options: {
    fallback: () => T;
    backupDir?: string;
    validate?: (val: unknown) => val is T;
  },
): T {
  const isValid = options.validate ?? ((v: unknown): v is T => v !== null && typeof v === 'object');

  if (fs.existsSync(targetPath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
      if (isValid(parsed)) {
        return parsed;
      }
    } catch {
      // Quarantine corrupted file so user data isn't silently overwritten without trace
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.renameSync(targetPath, `${targetPath}.corrupt-${stamp}`);
      } catch {
        // ignore rename error
      }
    }
  }

  // Attempt automatic recovery from newest valid rotating backup
  if (options.backupDir && fs.existsSync(options.backupDir)) {
    const base = path.basename(targetPath);
    try {
      const baks = fs
        .readdirSync(options.backupDir)
        .filter((f) => f.startsWith(`${base}.`) && f.endsWith('.bak'))
        .sort()
        .reverse();
      for (const bak of baks) {
        try {
          const raw = fs.readFileSync(path.join(options.backupDir, bak), 'utf8');
          const parsed: unknown = JSON.parse(raw);
          if (isValid(parsed)) {
            try {
              safeAtomicWrite(targetPath, raw);
            } catch {
              // ignore restore write error
            }
            return parsed;
          }
        } catch {
          // try older backup
        }
      }
    } catch {
      // ignore backup scan error
    }
  }

  return options.fallback();
}

export interface LinkOrCopyOptions {
  /** Internal hook for testing EPERM fallback */
  _symlinkFn?: typeof fs.symlinkSync;
}

export interface LinkOrCopyResult {
  method: 'symlink' | 'junction' | 'managed-copy';
  hash?: string;
}

export function copyDirRecursiveSafe(
  src: string,
  dest: string,
  visited: Set<string> = new Set(),
  depth = 0,
  preserveSymlinks = false,
): void {
  if (depth > 20) return;
  let realSrc: string;
  let st: fs.Stats;
  try {
    realSrc = fs.realpathSync(src);
    st = fs.statSync(realSrc);
  } catch {
    return;
  }
  const visitKey = st.ino !== 0 ? `${st.dev}:${st.ino}` : realSrc;
  if (visited.has(visitKey)) return;
  visited.add(visitKey);

  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcChild = path.join(src, entry.name);
    const destChild = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) {
      let target: string;
      try {
        target = fs.readlinkSync(srcChild);
      } catch {
        continue;
      }
      if (preserveSymlinks) {
        try {
          const linkType = inferSymlinkType(srcChild, target);
          fs.symlinkSync(target, destChild, linkType);
          continue;
        } catch {
          // fall through to dereferenced copy if symlink creation fails
        }
      }
      const chain = resolveSymlinkChain(srcChild);
      if (chain.error || !chain.canonicalPath) continue; // skip broken/loop symlink cleanly
      try {
        const targetStat = fs.statSync(chain.canonicalPath);
        if (targetStat.isDirectory()) {
          copyDirRecursiveSafe(chain.canonicalPath, destChild, visited, depth + 1, preserveSymlinks);
        } else if (targetStat.isFile()) {
          fs.copyFileSync(chain.canonicalPath, destChild);
        }
      } catch {
        // skip unreadable
      }
    } else if (entry.isDirectory()) {
      copyDirRecursiveSafe(srcChild, destChild, visited, depth + 1, preserveSymlinks);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcChild, destChild);
    }
  }
}

export function inferSymlinkType(linkPath: string, rawTarget: string): fs.symlink.Type {
  const resolved = path.isAbsolute(rawTarget)
    ? rawTarget
    : path.resolve(path.dirname(linkPath), rawTarget);
  try {
    const st = fs.statSync(resolved);
    if (st.isDirectory()) {
      return process.platform === 'win32' ? 'junction' : 'dir';
    }
  } catch {
    // Broken link: default to dir/junction on Windows if target has no extension
    if (process.platform === 'win32' && !path.extname(rawTarget)) {
      return 'junction';
    }
  }
  return 'file';
}

/**
 * Safely links a file or directory (verifying src BEFORE touching dest,
 * preferring Windows junction for dirs, streaming copy on EPERM fallback).
 */
export function safeLinkOrCopy(
  srcPath: string,
  destPath: string,
  options: LinkOrCopyOptions = {},
): LinkOrCopyResult {
  const symlinkFn = options._symlinkFn ?? fs.symlinkSync;
  // Validate source FIRST so we never destroy an existing dest if src is broken
  const stat = fs.statSync(srcPath);
  const isDir = stat.isDirectory();
  if (!isDir && !stat.isFile()) {
    throw new Error(`Unsupported source type for safeLinkOrCopy: ${srcPath}`);
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    const lst = fs.lstatSync(destPath);
    if (lst.isSymbolicLink() || lst.isFile()) {
      fs.unlinkSync(destPath);
    } else if (lst.isDirectory()) {
      fs.rmSync(destPath, { recursive: true, force: true });
    }
  } catch {
    // dest does not exist
  }

  const isWin = process.platform === 'win32';
  const linkType: fs.symlink.Type = isDir
    ? isWin
      ? 'junction'
      : 'dir'
    : 'file';

  try {
    symlinkFn(srcPath, destPath, linkType);
    return { method: isDir && isWin ? 'junction' : 'symlink' };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EXDEV' && code !== 'ENOSYS') {
      throw err;
    }
    if (isDir) {
      copyDirRecursiveSafe(srcPath, destPath, new Set(), 0, false);
      const hash = sha256(`${srcPath}:${stat.mtimeMs}`);
      fs.writeFileSync(path.join(destPath, '.skill-bridge-hash'), hash, 'utf8');
      return { method: 'managed-copy', hash };
    } else {
      fs.copyFileSync(srcPath, destPath);
      return { method: 'managed-copy', hash: sha256(`${srcPath}:${stat.size}:${stat.mtimeMs}`) };
    }
  }
}

/**
 * Safely moves a file, symlink, or directory across filesystems (handles EXDEV
 * and preserves internal symlinks + Windows junction types).
 */
export function safeMoveEntry(srcPath: string, destPath: string): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const lst = fs.lstatSync(srcPath);

  if (lst.isSymbolicLink()) {
    const target = fs.readlinkSync(srcPath);
    try {
      fs.renameSync(srcPath, destPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EXDEV') throw err;
      const linkType = inferSymlinkType(srcPath, target);
      fs.symlinkSync(target, destPath, linkType);
      fs.unlinkSync(srcPath);
    }
    return;
  }

  try {
    fs.renameSync(srcPath, destPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') throw err;
    if (lst.isDirectory()) {
      copyDirRecursiveSafe(srcPath, destPath, new Set(), 0, true);
      fs.rmSync(srcPath, { recursive: true, force: true });
    } else {
      fs.copyFileSync(srcPath, destPath);
      fs.unlinkSync(srcPath);
    }
  }
}

/**
 * Resolves symlink chains step-by-step with cycle detection.
 */
export function resolveSymlinkChain(entryPath: string, maxHops = 20): {
  isSymlink: boolean;
  chain: string[];
  canonicalPath: string | null;
  error: 'enoent' | 'eloop' | 'eacces' | null;
} {
  const chain: string[] = [];
  let current = entryPath;
  let isSymlink = false;
  const seen = new Set<string>();

  for (let hop = 0; hop <= maxHops; hop++) {
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(current);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      return {
        isSymlink,
        chain,
        canonicalPath: null,
        error: code === 'EACCES' || code === 'EPERM' ? 'eacces' : 'enoent',
      };
    }

    if (!lst.isSymbolicLink()) {
      try {
        const canonicalPath = fs.realpathSync(current);
        return { isSymlink, chain, canonicalPath, error: null };
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        return {
          isSymlink,
          chain,
          canonicalPath: null,
          error: code === 'ELOOP' ? 'eloop' : code === 'EACCES' ? 'eacces' : 'enoent',
        };
      }
    }

    isSymlink = true;
    const normalized = path.resolve(current);
    const seenKey = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(seenKey)) {
      return { isSymlink: true, chain, canonicalPath: null, error: 'eloop' };
    }
    seen.add(seenKey);

    let target: string;
    try {
      target = fs.readlinkSync(current);
    } catch {
      return { isSymlink: true, chain, canonicalPath: null, error: 'eacces' };
    }
    const nextPath = path.isAbsolute(target)
      ? target
      : path.resolve(path.dirname(current), target);
    chain.push(nextPath);
    current = nextPath;
  }

  return { isSymlink: true, chain, canonicalPath: null, error: 'eloop' };
}
