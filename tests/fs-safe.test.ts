import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  withFileLock,
  safeAtomicWrite,
  safeLinkOrCopy,
  safeReadText,
  resolveSymlinkChain,
} from '../src/core/fs-safe.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-fs-safe-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('fs-safe primitives', () => {
  it('serializes concurrent access with withFileLock and cleans stale PID locks', async () => {
    const dir = makeTmpDir();
    const lockPath = path.join(dir, 'state.lock');

    // Create a stale lock pointing to a non-existent PID
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999999, createdAt: Date.now() - 60000 }),
      'utf8',
    );

    const events: string[] = [];
    await Promise.all([
      withFileLock(lockPath, async () => {
        events.push('start-1');
        await new Promise((r) => setTimeout(r, 60));
        events.push('end-1');
      }),
      withFileLock(lockPath, async () => {
        events.push('start-2');
        await new Promise((r) => setTimeout(r, 30));
        events.push('end-2');
      }),
    ]);

    expect(
      (events[0] === 'start-1' && events[1] === 'end-1' && events[2] === 'start-2' && events[3] === 'end-2') ||
        (events[0] === 'start-2' && events[1] === 'end-2' && events[2] === 'start-1' && events[3] === 'end-1'),
    ).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('performs atomic writes with EXDEV fallback and rotating backups', () => {
    const dir = makeTmpDir();
    const target = path.join(dir, 'skills.json');
    const backupDir = path.join(dir, 'backups');

    safeAtomicWrite(target, '{"v":1}', { backupDir });
    expect(fs.readFileSync(target, 'utf8')).toBe('{"v":1}');

    // Simulate EXDEV on renameSync
    safeAtomicWrite(target, '{"v":2}', {
      backupDir,
      _renameFn: () => {
        const err = new Error('EXDEV') as NodeJS.ErrnoException;
        err.code = 'EXDEV';
        throw err;
      },
    });
    expect(fs.readFileSync(target, 'utf8')).toBe('{"v":2}');
    const baks = fs.readdirSync(backupDir);
    expect(baks.length).toBe(1);
    expect(fs.readFileSync(path.join(backupDir, baks[0]!), 'utf8')).toBe('{"v":1}');
  });

  it('falls back from symlink to hash-tagged managed-copy on EPERM', () => {
    const dir = makeTmpDir();
    const srcDir = path.join(dir, 'src-scripts');
    const destDir = path.join(dir, 'dest-scripts');
    fs.mkdirSync(srcDir);
    fs.writeFileSync(path.join(srcDir, 'run.sh'), 'echo hi', 'utf8');

    const res = safeLinkOrCopy(srcDir, destDir, {
      _symlinkFn: () => {
        const err = new Error('EPERM') as NodeJS.ErrnoException;
        err.code = 'EPERM';
        throw err;
      },
    });
    expect(res.method).toBe('managed-copy');
    expect(fs.readFileSync(path.join(destDir, 'run.sh'), 'utf8')).toBe('echo hi');
    expect(fs.existsSync(path.join(destDir, '.skill-bridge-hash'))).toBe(true);
  });

  it('truncates oversized files and flags binary files in safeReadText', () => {
    const dir = makeTmpDir();
    const big = path.join(dir, 'big.md');
    fs.writeFileSync(big, 'A'.repeat(2048), 'utf8');
    const r1 = safeReadText(big, 512);
    expect(r1.truncated).toBe(true);
    expect(r1.content.length).toBe(512);
    expect(r1.isBinary).toBe(false);

    const bin = path.join(dir, 'bin.md');
    fs.writeFileSync(bin, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    const r2 = safeReadText(bin);
    expect(r2.isBinary).toBe(true);
    expect(r2.content).toBe('');
  });

  it('resolves multi-hop symlinks and catches symlink loops without throwing', () => {
    const dir = makeTmpDir();
    const real = path.join(dir, 'real');
    const hop1 = path.join(dir, 'hop1');
    const hop2 = path.join(dir, 'hop2');
    fs.mkdirSync(real);
    fs.symlinkSync(real, hop1);
    fs.symlinkSync('hop1', hop2);

    const ok = resolveSymlinkChain(hop2);
    expect(ok.error).toBeNull();
    expect(ok.isSymlink).toBe(true);
    expect(ok.chain.length).toBe(2);
    expect(ok.canonicalPath).toBe(fs.realpathSync(real));

    const loopA = path.join(dir, 'loopA');
    const loopB = path.join(dir, 'loopB');
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);
    const loopRes = resolveSymlinkChain(loopA);
    expect(loopRes.error).toBe('eloop');
    expect(loopRes.canonicalPath).toBeNull();
  });
});
