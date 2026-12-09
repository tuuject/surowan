/**
 * Agent-facing docs point at files instead of restating them, so a dangling
 * relative link is a dead instruction. Every relative link in these docs must
 * resolve to a file or directory in the checkout.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { listFiles, REPO_ROOT, readRepoFile } from './shared.ts';

function agentDocs(): string[] {
  const docs = ['AGENTS.md', 'CONTRIBUTING.md'];
  if (existsSync(join(REPO_ROOT, 'agent-doc'))) {
    docs.push(...listFiles('agent-doc', (name) => name.endsWith('.md')).filter((file) => file.split('/').length === 2));
  }
  docs.push(
    ...listFiles('skills', (name) => name.endsWith('.md')).filter((file) => file.startsWith('skills/surowan-dev-')),
  );
  return docs.filter((file) => existsSync(join(REPO_ROOT, file)));
}

test('relative links in agent-facing docs resolve', () => {
  const broken: string[] = [];
  for (const file of agentDocs()) {
    // Fenced and inline code are example text, not navigation.
    const text = readRepoFile(file)
      .replace(/^```[\s\S]*?^```/gm, '')
      .replace(/`[^`\n]*`/g, '');
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1] ?? '';
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) {
        continue;
      }
      const path = decodeURIComponent(target.split('#')[0] ?? '');
      if (!existsSync(join(REPO_ROOT, dirname(file), path))) {
        broken.push(`${file}: ${target}`);
      }
    }
  }
  expect(broken).toEqual([]);
});
