import { colors } from '@/theme/tokens';
import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'code'; language: string; code: string }
  | { kind: 'list_item'; bullet: string; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'paragraph'; text: string };

export type InlineRun =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'italic'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; label: string; url: string };

const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)]+)\)/g;

/**
 * Strip remote image syntax before parsing/rendering (HARD-06).
 */
export function stripRemoteImages(markdown: string): string {
  return markdown.replace(MD_IMAGE_RE, (_m, alt: string) => {
    const label = alt.trim() || 'image';
    return `[image omitted: ${label}]`;
  });
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const safe = stripRemoteImages(raw);
  const breaks = (text: string) => text.replace(/<br\s*\/?>/gi, '\n');
  const lines = safe.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', language: lang, code: codeLines.join('\n') });
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      blocks.push({
        kind: 'heading',
        level: hMatch[1].length as 1 | 2 | 3,
        text: hMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Simple pipe table (header | separator | rows)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => breaks(c).trim());
      const headers = parseRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(parseRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // List item (bullet or numbered)
    const listMatch = line.match(/^\s*(?:([-*])|(\d+\.))\s+(.+)$/);
    if (listMatch) {
      blocks.push({
        kind: 'list_item',
        bullet: listMatch[1] ? '•' : listMatch[2],
        text: listMatch[3],
      });
      i += 1;
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trimStart().startsWith('```') &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

export function parseInlineRuns(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const tokenRe =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ kind: 'text', text: text.slice(lastIndex, match.index) });
    }
    if (match[1]) {
      runs.push({ kind: 'code', text: match[1].slice(1, -1) });
    } else if (match[2]) {
      runs.push({ kind: 'bold', text: match[2].slice(2, -2) });
    } else if (match[3]) {
      runs.push({ kind: 'italic', text: match[3].slice(1, -1) });
    } else if (match[4]) {
      runs.push({ kind: 'link', label: match[5], url: match[6] });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    runs.push({ kind: 'text', text: text.slice(lastIndex) });
  }
  return runs;
}

function renderInline(text: string, baseStyle?: object) {
  const runs = parseInlineRuns(text);
  return runs.map((run, idx) => {
    if (run.kind === 'bold') {
      return (
        <Text key={idx} style={[baseStyle, styles.bold]}>
          {run.text}
        </Text>
      );
    }
    if (run.kind === 'italic') {
      return (
        <Text key={idx} style={[baseStyle, styles.italic]}>
          {run.text}
        </Text>
      );
    }
    if (run.kind === 'code') {
      return (
        <Text key={idx} style={[baseStyle, styles.inlineCode]}>
          {run.text}
        </Text>
      );
    }
    if (run.kind === 'link') {
      return (
        <Text
          key={idx}
          style={[baseStyle, styles.link]}
          onPress={() => {
            if (/^https?:\/\//i.test(run.url)) {
              void Linking.openURL(run.url);
            }
          }}
        >
          {run.label}
        </Text>
      );
    }
    return (
      <Text key={idx} style={baseStyle}>
        {run.text}
      </Text>
    );
  });
}

export function SafeMarkdown({ content }: { content: string }) {
  const blocks = parseMarkdownBlocks(content);
  if (blocks.length === 0) {
    return <Text style={styles.body}>{stripRemoteImages(content)}</Text>;
  }

  return (
    <View style={styles.container}>
      {blocks.map((block, idx) => {
        if (block.kind === 'heading') {
          const hStyle =
            block.level === 1
              ? styles.h1
              : block.level === 2
                ? styles.h2
                : styles.h3;
          return (
            <Text key={idx} style={hStyle}>
              {renderInline(block.text, hStyle)}
            </Text>
          );
        }
        if (block.kind === 'code') {
          return (
            <View key={idx} style={styles.codeBlock}>
              {block.language ? (
                <Text style={styles.codeLang}>{block.language}</Text>
              ) : null}
              <Text style={styles.codeText}>{block.code}</Text>
            </View>
          );
        }
        if (block.kind === 'list_item') {
          return (
            <View key={idx} style={styles.listRow}>
              <Text style={styles.bullet}>{block.bullet}</Text>
              <Text style={styles.listBody}>{renderInline(block.text, styles.body)}</Text>
            </View>
          );
        }
        if (block.kind === 'table') {
          return (
            <View key={idx} style={styles.table}>
              <View style={[styles.tableRow, styles.tableHeaderRow]}>
                {block.headers.map((h, ci) => (
                  <Text key={ci} style={styles.tableHeaderCell}>
                    {renderInline(h)}
                  </Text>
                ))}
              </View>
              {block.rows.map((r, ri) => (
                <View key={ri} style={styles.tableRow}>
                  {r.map((cell, ci) => (
                    <Text key={ci} style={styles.tableCell}>
                      {renderInline(cell)}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          );
        }
        return (
          <Text key={idx} style={styles.body}>
            {renderInline(block.text, styles.body)}
          </Text>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 6,
  },
  body: {
    color: '#F3F4F6',
    fontSize: 15,
    lineHeight: 22,
  },
  bold: {
    fontWeight: '700',
  },
  italic: {
    fontStyle: 'italic',
  },
  inlineCode: {
    fontFamily: 'monospace',
    backgroundColor: colors.surfaceElevated,
    color: colors.accent,
    fontSize: 13,
  },
  link: {
    color: colors.accent,
    textDecorationLine: 'underline',
  },
  h1: {
    color: colors.text,
    fontSize: 19,
    fontWeight: '700',
    lineHeight: 26,
  },
  h2: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    lineHeight: 24,
  },
  h3: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 22,
  },
  codeBlock: {
    backgroundColor: colors.bgSubtle,
    borderColor: 'rgba(255, 255, 255, 0.1)',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 4,
  },
  codeLang: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '600',
  },
  codeText: {
    color: '#E4E4E7',
    fontFamily: 'monospace',
    fontSize: 13,
    lineHeight: 19,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  bullet: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 22,
  },
  listBody: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    lineHeight: 22,
  },
  table: {
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 10,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255, 255, 255, 0.08)',
  },
  tableHeaderRow: {
    backgroundColor: colors.surfaceElevated,
  },
  tableHeaderCell: {
    flex: 1,
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
    padding: 8,
  },
  tableCell: {
    flex: 1,
    color: '#D4D4D8',
    fontSize: 12,
    padding: 8,
  },
});
