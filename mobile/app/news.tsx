import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  SafeAreaView,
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
import { useUIStore } from '@/store/ui';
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
    <SafeAreaView style={styles.container}>
      <View style={styles.navBar}>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.backText}>‹ Back</Text>
        </Pressable>
        <Text style={styles.navTitle}>News Digest</Text>
        <Pressable
          style={styles.refreshBtn}
          onPress={() => void handleRefresh()}
          disabled={refreshing}
        >
          <Text style={styles.refreshText}>{refreshing ? 'Syncing...' : 'Refresh'}</Text>
        </Pressable>
      </View>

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
            <ActivityIndicator style={styles.loader} color="#60A5FA" />
          ) : (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>
                {sources.length === 0
                  ? 'No news sources configured yet. Add sources and topics in Settings.'
                  : 'No news items cached yet. Tap Refresh to fetch from your sources.'}
              </Text>
              <Pressable style={styles.settingsBtn} onPress={() => router.push('/settings')}>
                <Text style={styles.settingsBtnText}>Manage Topics & Sources</Text>
              </Pressable>
            </View>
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
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  navBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  backText: {
    color: '#93C5FD',
    fontSize: 15,
    fontWeight: '600',
  },
  navTitle: {
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
  },
  refreshBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  refreshText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '700',
  },
  warnBanner: {
    backgroundColor: '#3B181A',
    borderBottomWidth: 1,
    borderBottomColor: '#991B1B',
    padding: 12,
    gap: 2,
  },
  warnTitle: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '700',
  },
  warnCopy: {
    color: '#FECACA',
    fontSize: 11,
  },
  topicWrap: {
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  topicBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  topicPill: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  topicPillActive: {
    backgroundColor: '#1E3A8A',
    borderColor: '#60A5FA',
  },
  topicText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '600',
  },
  topicTextActive: {
    color: '#DBEAFE',
  },
  listContent: {
    padding: 14,
    paddingBottom: 40,
    gap: 10,
  },
  loader: {
    marginTop: 28,
  },
  emptyBox: {
    alignItems: 'center',
    padding: 24,
    gap: 12,
  },
  emptyText: {
    color: '#6B7280',
    fontSize: 13,
    textAlign: 'center',
  },
  settingsBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  settingsBtnText: {
    color: '#93C5FD',
    fontSize: 13,
    fontWeight: '600',
  },
  card: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  scoreBadge: {
    color: '#93C5FD',
    fontSize: 10,
    fontWeight: '700',
  },
  dateText: {
    color: '#6B7280',
    fontSize: 11,
  },
  titleText: {
    color: '#F3F4F6',
    fontSize: 14,
    fontWeight: '700',
  },
  summaryText: {
    color: '#D1D5DB',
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
    color: '#9CA3AF',
    fontSize: 11,
  },
  openBtn: {
    backgroundColor: '#172033',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  openText: {
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '600',
  },
});
