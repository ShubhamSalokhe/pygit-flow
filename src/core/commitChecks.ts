import { PreCommitIssue } from './types';

const TODO_REGEX = /\b(TODO|FIXME|HACK|XXX)\b[:\s]?(.*)/;
const DEBUGGER_REGEX = /\b(debugger\s*;|pdb\.set_trace\(|breakpoint\(\)|binding\.pry|var_dump\(|dd\()/;

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'GitHub Token', regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,}\b/ },
  { label: 'GitHub Fine-Grained Token', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { label: 'Private Key Block', regex: /-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { label: 'Google API Key', regex: /\bAIza[0-9A-Za-z\-_]{35}\b/ },
  { label: 'OpenAI / Secret Key', regex: /\bsk-(?:proj-)?[A-Za-z0-9\-_]{24,}\b/ },
  { label: 'Slack Token', regex: /\bxox[baprs]-[0-9A-Za-z\-]{10,}\b/ },
  {
    label: 'Hardcoded Credential',
    regex: /\b(password|passwd|api_key|apikey|client_secret|access_token)\s*[:=]\s*['"][^'"]{8,}['"]/i,
  },
];

/**
 * Analyze newly added lines in a file for PyGit Pro pre-commit checks:
 * Secret / credential leaks, TODO/FIXME comments, debugger breakpoints, and trailing whitespace.
 */
export function analyzeAddedLines(
  filePath: string,
  addedLines: Array<{ line: number; text: string }>,
  opts: {
    checkSecrets?: boolean;
    checkTodo?: boolean;
    checkDebugger?: boolean;
    checkWhitespace?: boolean;
  }
): PreCommitIssue[] {
  const issues: PreCommitIssue[] = [];

  for (const entry of addedLines) {
    if (opts.checkSecrets) {
      for (const pat of SECRET_PATTERNS) {
        if (pat.regex.test(entry.text)) {
          issues.push({
            file: filePath,
            line: entry.line,
            kind: 'secret',
            message: `Possible ${pat.label} detected — remove before committing!`,
          });
          break;
        }
      }
    }
    if (opts.checkTodo) {
      const m = entry.text.match(TODO_REGEX);
      if (m) {
        issues.push({
          file: filePath,
          line: entry.line,
          kind: 'todo',
          message: `${m[1]}${m[2] ? ': ' + m[2].trim() : ''}`,
        });
      }
    }
    if (opts.checkDebugger && DEBUGGER_REGEX.test(entry.text)) {
      issues.push({
        file: filePath,
        line: entry.line,
        kind: 'debugger',
        message: `Possible debug statement: ${entry.text.trim().slice(0, 60)}`,
      });
    }
    if (opts.checkWhitespace && /[ \t]+$/.test(entry.text)) {
      issues.push({
        file: filePath,
        line: entry.line,
        kind: 'whitespace',
        message: 'Trailing whitespace',
      });
    }
  }

  return issues;
}

/**
 * Strip trailing horizontal whitespace on every line while preserving line endings.
 */
export function stripTrailingWhitespace(content: string): string {
  return content.replace(/[ \t]+(\r?\n|$)/g, '$1');
}

/**
 * Parse unified diff text to extract added lines per file with their new line numbers.
 */
export function extractAddedLinesFromDiff(
  diffText: string
): Array<{ file: string; line: number; text: string }> {
  const results: Array<{ file: string; line: number; text: string }> = [];
  let currentFile = '';
  let newLine = 0;

  for (const raw of diffText.split(/\r?\n/)) {
    if (raw.startsWith('+++ b/')) {
      currentFile = raw.slice('+++ b/'.length);
      continue;
    }
    if (raw.startsWith('+++ /dev/null')) {
      currentFile = '';
      continue;
    }
    const hunkMatch = raw.match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/);
    if (hunkMatch) {
      newLine = parseInt(hunkMatch[1], 10);
      continue;
    }
    if (!currentFile) continue;
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      results.push({ file: currentFile, line: newLine++, text: raw.slice(1) });
    } else if (raw.startsWith(' ')) {
      newLine += 1;
    }
  }

  return results;
}
