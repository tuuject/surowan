interface ParsedMarkdown {
  readonly title: string;
  readonly description: string;
  readonly body: string;
}

export interface HeadingRange {
  readonly id: string;
  readonly title: string;
  readonly level: number;
  readonly start: number;
  readonly end: number;
}

export function parseMarkdown(text: string, fallbackTitle: string): ParsedMarkdown {
  let body = text;
  const fallback = fallbackTitle.replace(/\.md$/u, '');
  let title = fallback;
  let description = '';
  let named = '';
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 4);
    if (end >= 0) {
      const frontmatter = text.slice(4, end);
      body = text.slice(end + 5);
      for (const rawLine of frontmatter.split('\n')) {
        const line = rawLine.trim();
        const separator = line.indexOf(':');
        if (separator <= 0) {
          continue;
        }
        const key = line.slice(0, separator).trim();
        const value = unquote(line.slice(separator + 1).trim());
        if (key === 'title' && value.length > 0) {
          title = value;
        }
        if (key === 'description' && value.length > 0) {
          description = value;
        }
        if (key === 'name' && value.length > 0) {
          named = value;
        }
      }
    }
  }
  const heading = body.match(/^#\s+(.+)$/mu)?.[1]?.trim() ?? '';
  if (title === fallback && heading.length > 0) {
    title = heading;
  } else if (title === fallback && named.length > 0) {
    title = named;
  }
  if (description.length === 0) {
    description = heading.length > 0 ? heading : title;
  }
  return { title, description, body };
}

function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

export function headingRanges(text: string): readonly HeadingRange[] {
  const lines = text.split('\n');
  const headings: { title: string; level: number; start: number }[] = [];
  let offset = 0;
  let fence: string | null = null;
  for (const line of lines) {
    const fenceMatch = line.match(/^(`{3,}|~{3,})/u);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? '';
      if (fence === null) {
        fence = marker[0] ?? '`';
      } else if (marker.startsWith(fence)) {
        fence = null;
      }
    } else if (fence === null) {
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/u);
      if (heading !== null) {
        headings.push({ title: heading[2] ?? '', level: heading[1]?.length ?? 1, start: offset });
      }
    }
    offset += line.length + 1;
  }
  const used = new Map<string, number>();
  return headings.map((heading, index) => {
    const base = slugify(heading.title) || `section-${index + 1}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    // A section owns its subsections: it ends at the next heading of the same or a higher rank.
    const next = headings.slice(index + 1).find((candidate) => candidate.level <= heading.level);
    return {
      id: count === 1 ? base : `${base}-${count}`,
      title: heading.title,
      level: heading.level,
      start: heading.start,
      end: next === undefined ? text.length : next.start,
    };
  });
}

function slugify(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

export function findSection(ranges: readonly HeadingRange[], requested: string): HeadingRange | undefined {
  const needle = requested.trim();
  const slug = slugify(needle);
  return (
    ranges.find((range) => range.id === needle || range.id === slug) ??
    ranges.find((range) => range.title === needle) ??
    ranges.find((range) => range.title.toLowerCase() === needle.toLowerCase())
  );
}
