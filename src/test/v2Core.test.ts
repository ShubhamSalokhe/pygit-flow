import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyzeAddedLines,
  extractAddedLinesFromDiff,
  stripTrailingWhitespace,
} from '../core/commitChecks';
import {
  assembleMergedContent,
  hasConflictMarkers,
  parseConflictSegments,
  suggestSimpleResolution,
} from '../core/conflictParser';
import {
  buildSingleHunkPatch,
  extractGutterRanges,
  parseUnifiedDiff,
} from '../core/diffParser';
import {
  buildRewordQueue,
  formatRebaseTodo,
  validateRebasePlan,
} from '../core/rebasePlan';
import { RebasePlanItem } from '../core/types';

describe('conflictParser', () => {
  it('parses diff3 conflict markers and auto-suggests non-conflicting resolution', () => {
    const sample = [
      'line top',
      '<<<<<<< HEAD',
      'unchanged',
      '||||||| base',
      'unchanged',
      '=======',
      'updated by theirs',
      '>>>>>>> feature',
      'line bottom',
    ].join('\n');

    const segs = parseConflictSegments(sample);
    assert.equal(segs.length, 3);
    assert.equal(segs[0].kind, 'common');
    assert.equal(segs[1].kind, 'conflict');
    assert.equal(suggestSimpleResolution(segs[1]), 'theirs');

    const merged = assembleMergedContent(segs, { [segs[1].id]: 'theirs' });
    assert.equal(hasConflictMarkers(merged), false);
    assert.equal(merged, 'line top\nupdated by theirs\nline bottom');
  });

  it('supports both-ours-first, ignore, and preserves unresolved markers', () => {
    const segs = parseConflictSegments('<<<<<<< A\nfoo\n=======\nbar\n>>>>>>> B');
    const both = assembleMergedContent(segs, { [segs[0].id]: 'both-ours-first' });
    assert.equal(both, 'foo\nbar');

    const ignored = assembleMergedContent(segs, { [segs[0].id]: 'ignore' });
    assert.equal(ignored, '');

    const unresolved = assembleMergedContent(segs, {});
    assert.equal(hasConflictMarkers(unresolved), true);
  });
});

describe('diffParser', () => {
  it('parses multiple hunks, extracts gutter ranges, and builds single-hunk patch', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'index 111..222 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,2 +1,3 @@',
      ' line1',
      '+added',
      ' line2',
      '@@ -10,2 +11,2 @@',
      '-old',
      '+new',
      ' end',
    ].join('\n');

    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks.length, 2);
    assert.equal(parsed.hunks[0].kind, 'add');
    assert.equal(parsed.hunks[1].kind, 'modify');

    const ranges = extractGutterRanges(parsed);
    assert.deepEqual(ranges, [
      { kind: 'add', startLine: 1, endLine: 1, hunkIndex: 0 },
      { kind: 'modify', startLine: 10, endLine: 10, hunkIndex: 1 },
    ]);

    const patch0 = buildSingleHunkPatch(parsed, 0);
    assert.ok(patch0.includes('+added'));
    assert.ok(!patch0.includes('-old'));
  });
});

describe('rebasePlan', () => {
  const make = (hash: string, action: RebasePlanItem['action'], newMessage?: string): RebasePlanItem => ({
    hash,
    shortHash: hash.slice(0, 7),
    subject: `msg ${hash}`,
    authorName: 'Dev',
    action,
    newMessage,
  });

  it('rejects empty plans, all-drop plans, and leading squash/fixup', () => {
    assert.ok(validateRebasePlan([]));
    assert.ok(validateRebasePlan([make('a', 'drop')]));
    assert.ok(validateRebasePlan([make('a', 'squash')]));
    assert.ok(validateRebasePlan([make('a', 'drop'), make('b', 'fixup')]));
    assert.equal(validateRebasePlan([make('a', 'pick'), make('b', 'squash')]), null);
  });

  it('formats todo script and extracts reword queue', () => {
    const plan = [make('aaa', 'reword', 'New Subject'), make('bbb', 'fixup')];
    const todo = formatRebaseTodo(plan);
    assert.ok(todo.includes('reword aaa msg aaa'));
    assert.ok(todo.includes('fixup bbb msg bbb'));
    assert.deepEqual(buildRewordQueue(plan), [{ hash: 'aaa', message: 'New Subject' }]);
  });
});

describe('commitChecks', () => {
  it('detects TODOs, debugger statements, and trailing whitespace', () => {
    const issues = analyzeAddedLines(
      'src/main.py',
      [
        { line: 10, text: '# TODO: clean this up   ' },
        { line: 12, text: 'breakpoint()' },
      ],
      { checkTodo: true, checkDebugger: true, checkWhitespace: true }
    );
    assert.equal(issues.length, 3);
    assert.equal(stripTrailingWhitespace('hello   \nworld\t\r\n'), 'hello\nworld\r\n');
  });

  it('extracts added lines with accurate line numbers from unified diff', () => {
    const diff = [
      '+++ b/app.js',
      '@@ -4,0 +5,2 @@',
      '+const x = 1;',
      '+debugger;',
    ].join('\n');
    const added = extractAddedLinesFromDiff(diff);
    assert.deepEqual(added, [
      { file: 'app.js', line: 5, text: 'const x = 1;' },
      { file: 'app.js', line: 6, text: 'debugger;' },
    ]);
  });
});
