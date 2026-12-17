import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius, space } from '@/theme/tokens';
import type { BriefingCardData, NewsCardData, SourcesCardData } from '@/types/db';

interface SourcesCardProps {
  card: SourcesCardData | NewsCardData | BriefingCardData;
}

export function SourcesCard({ card }: SourcesCardProps) {
  function openUrl(url: string) {
    if (!url.startsWith('http://') && !url.startsWith('https://')) return;
    void Linking.openURL(url);
  }

  if (card.type === 'briefing') {
    const stats = card.stats ?? {};
    return (
      <View style={styles.card}>
        <Text style={styles.title}>
          {card.kind.toUpperCase()} BRIEFING · {card.slot_date}
        </Text>
        <View style={styles.statsRow}>
          {typeof stats.events === 'number' ? (
            <Text style={styles.statChip}>Events: {stats.events}</Text>
          ) : null}
          {typeof stats.due === 'number' ? (
            <Text style={styles.statChip}>Due: {stats.due}</Text>
          ) : null}
          {typeof stats.completed === 'number' ? (
            <Text style={styles.statChip}>Done: {stats.completed}</Text>
          ) : null}
          {typeof stats.mail === 'number' ? (
            <Text style={styles.statChip}>Mail: {stats.mail}</Text>
          ) : null}
          {typeof stats.news === 'number' ? (
            <Text style={styles.statChip}>News: {stats.news}</Text>
          ) : null}
        </View>
      </View>
    );
  }

  if (card.type === 'news') {
    return (
      <View style={styles.card}>
        <Text style={styles.title}>
          News Digest{card.topic ? ` · ${card.topic}` : ''}
        </Text>
        {card.items.map((item, idx) => (
          <Pressable
            key={item.id ?? `${item.url}-${idx}`}
            style={styles.row}
            onPress={() => openUrl(item.url)}
          >
            <Text style={styles.itemTitle} numberOfLines={2}>
              {idx + 1}. {item.title}
            </Text>
            {item.summary ? (
              <Text style={styles.snippet} numberOfLines={2}>
                {item.summary}
              </Text>
            ) : null}
          </Pressable>
        ))}
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Sources ({card.sources.length})</Text>
      {card.sources.map((src) => (
        <Pressable
          key={`${src.index}-${src.url}`}
          style={styles.row}
          onPress={() => openUrl(src.url)}
        >
          <Text style={styles.itemTitle} numberOfLines={1}>
            [{src.index}] {src.title}
          </Text>
          <Text style={styles.domainText} numberOfLines={1}>
            {src.domain}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: space.xs,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    gap: 6,
  },
  title: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  row: {
    backgroundColor: colors.bgSubtle,
    borderRadius: radius.sm,
    padding: 9,
    gap: 2,
  },
  itemTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  domainText: {
    color: colors.accent,
    fontSize: 11,
  },
  snippet: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  statsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  statChip: {
    backgroundColor: colors.surfaceElevated,
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
});
