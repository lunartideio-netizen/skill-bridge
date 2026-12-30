import fs from 'node:fs';

export class SkillDirectoryWatcher {
  private watchers: fs.FSWatcher[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private revision = 1;
  private lastChangedAt: string | null = null;

  constructor(private readonly onChange: () => void) {}

  getStatus(): { watchingCount: number; revision: number; lastChangedAt: string | null } {
    return {
      watchingCount: this.watchers.length,
      revision: this.revision,
      lastChangedAt: this.lastChangedAt,
    };
  }

  watchRoots(roots: string[]): void {
    this.close();
    const unique = [...new Set(roots)].slice(0, 24);
    for (const dir of unique) {
      try {
        if (!fs.existsSync(dir)) continue;
        const st = fs.statSync(dir);
        if (!st.isDirectory()) continue;
        let w: fs.FSWatcher;
        try {
          w = fs.watch(
            dir,
            { persistent: false, recursive: process.platform === 'darwin' || process.platform === 'win32' },
            () => this.scheduleNotify(),
          );
        } catch {
          w = fs.watch(dir, { persistent: false }, () => this.scheduleNotify());
        }
        w.on('error', () => {
          // Graceful ignore on EPERM / ENOSPC / deleted dir
        });
        this.watchers.push(w);
      } catch {
        // Skip unwatcheable directories silently
      }
    }
  }

  private scheduleNotify(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.revision += 1;
      this.lastChangedAt = new Date().toISOString();
      this.onChange();
    }, 600);
  }

  close(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.watchers = [];
  }
}
