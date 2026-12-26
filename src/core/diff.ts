import crypto from 'node:crypto';
import type { DiffLine } from './types.js';

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

/**
 * Compact LCS-based line diff bounded to avoid O(N*M) blowup on huge files.
 */
export function computeLineDiff(leftText: string, rightText: string, maxLines = 300): DiffLine[] {
  const a = leftText.replace(/\r\n/g, '\n').split('\n').slice(0, maxLines);
  const b = rightText.replace(/\r\n/g, '\n').split('\n').slice(0, maxLines);
  const m = a.length;
  const n = b.length;

  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', line: a[i]! });
      i++;
      j++;
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      out.push({ type: 'del', line: a[i]! });
      i++;
    } else {
      out.push({ type: 'add', line: b[j]! });
      j++;
    }
  }
  while (i < m) out.push({ type: 'del', line: a[i++]! });
  while (j < n) out.push({ type: 'add', line: b[j++]! });
  return out;
}
