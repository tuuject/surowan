import { readFileSync } from 'node:fs';

/**
 * commit-msg guard: the subject line is a short English imperative sentence (`Fix sticker vision parsing`,
 * `docs: add X devlog`). Only the mechanical part is checked: printable ASCII, at most 72 characters, no
 * trailing period. Merge, revert, fixup and squash subjects that git writes itself pass untouched.
 *
 * .githooks/commit-msg runs it; scripts/git-hooks.ts points core.hooksPath there.
 */

const MAX_SUBJECT = 72;

export function subjectProblems(message: string): string[] {
  const subject =
    message
      .split('\n')
      .find((line) => line.trim() !== '' && !line.startsWith('#'))
      ?.trimEnd() ?? '';
  if (/^(?:Merge |Revert "|fixup! |squash! |amend! )/.test(subject)) {
    return [];
  }
  const problems: string[] = [];
  if (subject === '') {
    problems.push('the subject line is empty');
  }
  if (!/^[\x20-\x7e]*$/.test(subject)) {
    problems.push('write the subject in English (printable ASCII only)');
  }
  if (subject.length > MAX_SUBJECT) {
    problems.push(`keep the subject within ${MAX_SUBJECT} characters (it has ${subject.length})`);
  }
  if (subject.endsWith('.')) {
    problems.push('drop the trailing period from the subject');
  }
  return problems;
}

if (import.meta.main) {
  const path = process.argv[2];
  if (path === undefined) {
    console.error('usage: commit-msg.ts <message-file>');
    process.exit(2);
  }
  const problems = subjectProblems(readFileSync(path, 'utf8'));
  if (problems.length > 0) {
    console.error(`commit-msg: ${problems.join('; ')}`);
    process.exit(1);
  }
}
