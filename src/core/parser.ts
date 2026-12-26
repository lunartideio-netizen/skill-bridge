import path from 'node:path';
import type { SkillFormat } from './types.js';
import { safeReadText, DEFAULT_MAX_READ_BYTES } from './fs-safe.js';

export interface ParsedSkill {
  name: string;
  description: string;
  body: string;
  rawContent: string;
  headings: string[];
  hasFrontmatter: boolean;
  frontmatterRaw: Record<string, string>;
  missingFrontmatter: boolean;
  byteSize: number;
  truncated: boolean;
  estimatedTokens: number;
  parseError: string | null;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkCount++;
    } else {
      otherCount++;
    }
  }
  return Math.ceil(cjkCount * 1.1 + otherCount / 3.8);
}

export function extractHeadings(markdown: string, limit = 12): string[] {
  const headings: string[] = [];
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^#{1,2}\s+(.+?)\s*#*$/.exec(trimmed);
    if (match?.[1]) {
      headings.push(match[1].trim());
      if (headings.length >= limit) break;
    }
  }
  return headings;
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    // YAML single-quoted strings only escape '' -> '
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    // Proper single-pass double-quoted unescape
    return s.slice(1, -1).replace(/\\(["\\nrt])/g, (_, ch: string) => {
      if (ch === 'n') return '\n';
      if (ch === 'r') return '\r';
      if (ch === 't') return '\t';
      return ch;
    });
  }
  return s;
}

function sanitizeSingleLineName(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\r\n]+/g, ' ').trim();
  return cleaned || fallback;
}

/**
 * Lenient, zero-dependency YAML frontmatter parser supporting standard scalars,
 * quoted strings, and folded (`>`, `>-`) vs literal (`|`, `|-`) multiline blocks.
 */
export function parseFrontmatter(content: string): {
  hasFrontmatter: boolean;
  fields: Record<string, string>;
  body: string;
  error: string | null;
} {
  const normalized = content.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---\n') && !normalized.startsWith('---\r\n')) {
    return { hasFrontmatter: false, fields: {}, body: normalized, error: null };
  }

  const lines = normalized.split(/\r?\n/);
  let closingIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---' || lines[i]?.trim() === '...') {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      hasFrontmatter: false,
      fields: {},
      body: normalized,
      error: 'Unclosed YAML frontmatter delimiter (---)',
    };
  }

  const fmLines = lines.slice(1, closingIdx);
  const body = lines.slice(closingIdx + 1).join('\n').trimStart();
  const fields: Record<string, string> = {};

  let i = 0;
  while (i < fmLines.length) {
    const line = fmLines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      i++;
      continue;
    }

    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      i++;
      continue;
    }

    const key = match[1]!;
    const rest = (match[2] ?? '').trim();

    if (rest === '>' || rest === '>-' || rest === '>+' || rest === '|' || rest === '|-' || rest === '|+') {
      const folded = rest.startsWith('>');
      const blockLines: string[] = [];
      i++;
      while (i < fmLines.length) {
        const next = fmLines[i] ?? '';
        if (next.trim() === '') {
          blockLines.push('');
          i++;
          continue;
        }
        if (/^[ \t]+/.test(next)) {
          blockLines.push(next.replace(/^[ \t]+/, ''));
          i++;
        } else {
          break;
        }
      }
      if (folded) {
        fields[key] = blockLines.join(' ').replace(/\s+/g, ' ').trim();
      } else {
        // Preserve internal spaces and explicit newlines in literal `|` blocks
        fields[key] = blockLines.join('\n').trim();
      }
      continue;
    }

    if (rest === '') {
      const subLines: string[] = [];
      i++;
      while (i < fmLines.length) {
        const next = fmLines[i] ?? '';
        if (/^[ \t]+/.test(next)) {
          subLines.push(next.trim().replace(/^-\s*/, ''));
          i++;
        } else if (next.trim() === '') {
          i++;
        } else {
          break;
        }
      }
      fields[key] = subLines.filter(Boolean).join(', ');
      continue;
    }

    fields[key] = unquoteYamlScalar(rest);
    i++;
  }

  return { hasFrontmatter: true, fields, body, error: null };
}

function extractFallbackDescription(body: string, fallbackName: string): string {
  const lines = body.split(/\r?\n/);
  let inFence = false;
  const prose: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!line) {
      if (prose.length > 0) break;
      continue;
    }
    if (line.startsWith('#') || line.startsWith('<!--') || line.startsWith('---')) {
      if (prose.length > 0) break;
      continue;
    }
    prose.push(line.replace(/^[-*+]\s+/, ''));
    if (prose.join(' ').length >= 200) break;
  }
  const combined = prose.join(' ').replace(/\s+/g, ' ').trim();
  if (combined.length > 0) {
    return combined.length > 220 ? `${combined.slice(0, 217)}...` : combined;
  }
  return `Imported skill: ${fallbackName}`;
}

/**
 * Lightweight TOML parser for Gemini CLI `commands/*.toml` files.
 * Strips matched multiline triple-quoted blocks before scanning single-line keys
 * so key-like lines inside `prompt = """..."""` cannot corrupt top-level fields.
 */
function parseGeminiToml(content: string, fallbackName: string): {
  name: string;
  description: string;
  body: string;
  fields: Record<string, string>;
  error: string | null;
} {
  const fields: Record<string, string> = {};

  const multiRe = /^([A-Za-z0-9_-]+)\s*=\s*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/gm;
  const remaining = content.replace(multiRe, (_, key: string, dVal?: string, sVal?: string) => {
    fields[key] = (dVal ?? sVal ?? '').trim();
    return '';
  });

  // Match single-line double-quoted (supporting escaped \") or single-quoted strings
  const singleRe = /^([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\\r\n]|\\.)*)"|'([^'\r\n]*)')/gm;
  let m: RegExpExecArray | null;
  while ((m = singleRe.exec(remaining)) !== null) {
    const key = m[1]!;
    if (!(key in fields)) {
      const val =
        m[2] !== undefined
          ? m[2].replace(/\\(["\\nrt])/g, (_, ch: string) =>
              ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch,
            )
          : (m[3] ?? '');
      fields[key] = val.trim();
    }
  }

  const prompt = fields['prompt'] ?? '';
  if (!prompt && Object.keys(fields).length === 0) {
    return {
      name: fallbackName,
      description: '',
      body: content,
      fields,
      error: 'Invalid or empty Gemini command TOML (missing prompt)',
    };
  }

  const description =
    fields['description'] || extractFallbackDescription(prompt, fallbackName);
  return {
    name: sanitizeSingleLineName(fields['name'] ?? '', fallbackName),
    description,
    body: prompt,
    fields,
    error: null,
  };
}

export function deriveNameFromPath(filePath: string, format: SkillFormat): string {
  if (format === 'skill-md') {
    return path.basename(path.dirname(filePath));
  }
  const ext = path.extname(filePath);
  return path.basename(filePath, ext).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
}

export function parseSkillFile(
  filePath: string,
  format: SkillFormat,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): ParsedSkill {
  const fallbackName = deriveNameFromPath(filePath, format);

  let readRes: ReturnType<typeof safeReadText>;
  try {
    readRes = safeReadText(filePath, maxBytes);
  } catch (err: unknown) {
    return {
      name: fallbackName,
      description: '',
      body: '',
      rawContent: '',
      headings: [],
      hasFrontmatter: false,
      frontmatterRaw: {},
      missingFrontmatter: true,
      byteSize: 0,
      truncated: false,
      estimatedTokens: 0,
      parseError: err instanceof Error ? err.message : String(err),
    };
  }

  if (readRes.isBinary) {
    return {
      name: fallbackName,
      description: '',
      body: '',
      rawContent: '',
      headings: [],
      hasFrontmatter: false,
      frontmatterRaw: {},
      missingFrontmatter: true,
      byteSize: readRes.byteSize,
      truncated: readRes.truncated,
      estimatedTokens: 0,
      parseError: 'Binary file detected; not a valid UTF-8 text skill',
    };
  }

  if (format === 'gemini-toml') {
    const toml = parseGeminiToml(readRes.content, fallbackName);
    const headings = extractHeadings(toml.body);
    return {
      name: toml.name,
      description: toml.description,
      body: toml.body,
      rawContent: readRes.content,
      headings,
      hasFrontmatter: false,
      frontmatterRaw: toml.fields,
      missingFrontmatter: true,
      byteSize: readRes.byteSize,
      truncated: readRes.truncated,
      estimatedTokens: estimateTokens(`${toml.name} ${toml.description}`),
      parseError: toml.error,
    };
  }

  const fm = parseFrontmatter(readRes.content);
  const name = sanitizeSingleLineName(fm.fields['name'] ?? '', fallbackName);
  const description = (
    fm.fields['description'] || extractFallbackDescription(fm.body, name)
  ).trim();
  const headings = extractHeadings(fm.body);

  return {
    name,
    description,
    body: fm.body,
    rawContent: readRes.content,
    headings,
    hasFrontmatter: fm.hasFrontmatter,
    frontmatterRaw: fm.fields,
    missingFrontmatter: !fm.hasFrontmatter || !fm.fields['name'] || !fm.fields['description'],
    byteSize: readRes.byteSize,
    truncated: readRes.truncated,
    estimatedTokens: estimateTokens(`${name} ${description}`),
    parseError: fm.error,
  };
}
