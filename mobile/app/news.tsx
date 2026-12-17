import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { triggerNewsRefresh } from '@/api/news';
import {
  NEWS_ITEMS_KEY,
  NEWS_SOURCES_KEY,
  useNewsItems,
  useNewsSources,
} from '@/api/queries/news';
import { useProfile } from '@/api/queries/profile';
import { supabase } from '@/api/supabase';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { NewsItem } from '@/types/db';

function formatWhen(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export default function NewsScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const showToast = useUIStore((s) => s.showToast);

  const { data: profile } = useProfile();
  const { data: items = [], isLoading } = useNewsItems();
  const { data: sources = [] } = useNewsSources();

  const [selectedTopic, setSelectedTopic] = useState<string>('all');
  const [refreshing, setRefreshing] = useState(false);

  const disabledSources = useMemo(
    () => sources.filter((s) => !s.enabled && s.failure_count >= 5),
    [sources],
  );

  const availableTopics = useMemo(() => {
    const set = new Set<string>(profile?.settings?.news_topics ?? []);
    for (const item of items) {
      for (const t of item.topics ?? []) {
        if (t.trim()) set.add(t.trim());
      }
    }
    return ['all', ...Array.from(set)];
  }, [profile?.settings?.news_topics, items]);

  const filteredItems = useMemo(() => {
    if (selectedTopic === 'all') return items;
    const target = selectedTopic.toLowerCase();
    return items.filter((item) =>
      (item.topics ?? []).some((t) => t.toLowerCase() === target),
    );
  }, [items, selectedTopic]);

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      const res = await triggerNewsRefresh(token);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: NEWS_ITEMS_KEY }),
        queryClient.invalidateQueries({ queryKey: NEWS_SOURCES_KEY }),
      ]);
      showToast({ message: `Refreshed news: ${res.ingested} new item(s)` });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'News refresh failed' });
    } finally {
      setRefreshing(false);
    }
  }

  function handleOpenUrl(url: string) {
    if (!url.startsWith('http://') && !url.startsWith('https://')) return;
    void Linking.openURL(url);
  }

  return (
    <ScreenShell>
      <ScreenHeader
        title="News Digest"
        subtitle={`${sources.filter((s) => s.enabled).length} active source(s)`}
        showBack
        rightSlot={
          <Pressable
            style={styles.refreshBtn}
            onPress={() => void handleRefresh()}
            disabled={refreshing}
          >
            <Ionicons name="refresh-outline" size={14} color={colors.text} />
            <Text style={styles.refreshText}>{refreshing ? 'Syncing' : 'Refresh'}</Text>
          </Pressable>
        }
      />

      {disabledSources.length > 0 ? (
        <Pressable style={styles.warnBanner} onPress={() => router.push('/settings')}>
          <Text style={styles.warnTitle}>
            {disabledSources.length} news source(s) auto-disabled after 5 consecutive failures
          </Text>
          <Text style={styles.warnCopy}>
            Tap to review or re-enable in Settings: {disabledSources.map((s) => s.name).join(', ')}
          </Text>
        </Pressable>
      ) : null}

      <View style={styles.topicWrap}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.topicBar}>
          {availableTopics.map((topic) => (
            <Pressable
              key={topic}
              style={[styles.topicPill, selectedTopic === topic && styles.topicPillActive]}
              onPress={() => setSelectedTopic(topic)}
            >
              <Text style={[styles.topicText, selectedTopic === topic && styles.topicTextActive]}>
                {topic === 'all' ? 'All Topics' : topic}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>

      <FlatList<NewsItem>
        data={filteredItems}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          isLoading ? (
            <ActivityIndicator style={styles.loader} color={colors.accent} />
          ) : (
            <EmptyState
              icon="newspaper-outline"
              title="No news items cached"
              description={
                sources.length === 0
                  ? 'Add sources and topics in Settings or ask the assistant to add one.'
                  : 'Tap Refresh to fetch latest articles from your configured sources.'
              }
              actionLabel="Manage Sources"
              onAction={() => router.push('/settings')}
            />
          )
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.cardTop}>
              <Text style={styles.scoreBadge}>Score {item.score.toFixed(2)}</Text>
              <Text style={styles.dateText}>
                {formatWhen(item.published_at || item.fetched_at)}
              </Text>
            </View>
            <Text style={styles.titleText}>{item.title}</Text>
            {item.summary ? <Text style={styles.summaryText}>{item.summary}</Text> : null}

            <View style={styles.cardBottom}>
              <View style={styles.tagsRow}>
                {(item.topics ?? []).slice(0, 3).map((tag) => (
                  <Text key={tag} style={styles.tagPill}>
                    #{tag}
                  </Text>
                ))}
              </View>
              <Pressable style={styles.openBtn} onPress={() => handleOpenUrl(item.url)}>
                <Text style={styles.openText}>Read ↗</Text>
              </Pressable>
            </View>
          </View>
        )}
      />
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  refreshText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  warnBanner: {
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.dangerBorder,
    padding: space.md,
    gap: 2,
  },
  warnTitle: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  warnCopy: {
    color: colors.textSecondary,
    fontSize: 11,
  },
  topicWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  topicBar: {
    flexDirection: 'row',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  topicPill: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  topicPillActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  topicText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  topicTextActive: {
    color: colors.accent,
  },
  listContent: {
    padding: space.lg,
    paddingBottom: 40,
    gap: 10,
  },
  loader: {
    marginTop: 28,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: 13,
    gap: 6,
  },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  scoreBadge: {
    color: colors.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  dateText: {
    color: colors.textMuted,
    fontSize: 11,
  },
  titleText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  summaryText: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  cardBottom: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  tagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    flex: 1,
  },
  tagPill: {
    color: colors.textMuted,
    fontSize: 11,
  },
  openBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  openText: {
    color: colors.text,
    fontSize: 11,
    fontWeight: '600',
  },
});
