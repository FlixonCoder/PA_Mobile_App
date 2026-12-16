import { SafeAreaView, StyleSheet, Text, View } from 'react-native';

import { useUIStore } from '@/store/ui';

const STATUS_META = {
  online: { color: '#34D399', label: 'Online' },
  warming: { color: '#FBBF24', label: 'Waking assistant' },
  offline: { color: '#F87171', label: 'Offline' },
} as const;

export default function ChatScreen() {
  const backendStatus = useUIStore((s) => s.backendStatus);
  const status = STATUS_META[backendStatus];

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <View style={styles.personaChip}>
          <Text style={styles.personaText}>Personal Assistant</Text>
        </View>
        <View style={styles.statusPill}>
          <View style={[styles.dot, { backgroundColor: status.color }]} />
          <Text style={styles.statusText}>{status.label}</Text>
        </View>
      </View>

      <View style={styles.body}>
        <Text style={styles.title}>Single Persistent Thread</Text>
        <Text style={styles.copy}>
          Phase 0 shell ready. Streaming chat, personas, and action cards arrive in Phase 2.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  personaChip: {
    backgroundColor: '#172033',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  personaText: {
    color: '#93C5FD',
    fontSize: 13,
    fontWeight: '600',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '500',
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  title: {
    color: '#F3F4F6',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 8,
  },
  copy: {
    color: '#9CA3AF',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
});
