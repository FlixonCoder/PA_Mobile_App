import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from 'react-native';

import { useCreateNote, useNotes } from '@/api/queries/notes';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button, Sheet, kit } from '@/components/ui/Kit';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { ConversationPanel } from '@/features/voice/ConversationPanel';
import { useConversation } from '@/features/voice/useConversation';
import { useUIStore } from '@/store/ui';
import { colors } from '@/theme/tokens';

export default function NotesScreen() {
  const router = useRouter();
  const jarvis = useConversation();
  const { data: notes = [], isLoading, error } = useNotes();
  const create = useCreateNote();
  const showToast = useUIStore(s => s.showToast);
  const [query, setQuery] = useState('');
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return notes.filter(n => {
      const all = [n.title, n.summary, n.transcript, ...n.points, ...n.tags].join(' ').toLowerCase();
      return words.every(w => all.includes(w));
    });
  }, [notes, query]);

  if (jarvis.talking) return <ScreenShell><ConversationPanel voice={jarvis} /></ScreenShell>;

  return (
    <ScreenShell>
      <ScreenHeader title="Notes" subtitle="Say it now, sort it later" showBack />
      <FlatList
        data={shown} keyExtractor={n => n.id} contentContainerStyle={[kit.page, { gap: 12 }]} keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {jarvis.available && (
                <View style={{ flex: 1 }}>
                  <Button kind="main" icon="mic" disabled={jarvis.connecting} label="Talk out an idea" onPress={() => void jarvis.note()} />
                </View>
              )}
              <Button icon="create-outline" label="Write" onPress={() => setWriting(true)} />
            </View>
            {notes.length > 3 && (
              <TextInput style={kit.input} value={query} onChangeText={setQuery} placeholder="Search everything you’ve said"
                placeholderTextColor={colors.textMuted} accessibilityLabel="Search notes" />
            )}
            {error ? <Text style={[kit.soft, { color: colors.warning }]}>Can’t load notes. Check that the latest database update is installed.</Text> : null}
          </View>
        }
        ListEmptyComponent={isLoading ? <ActivityIndicator color={colors.accent} /> : query
          ? <EmptyState icon="search-outline" title="No matching notes" description="Try a different word." />
          : <EmptyState icon="bulb-outline" title="Your ideas go here" description="Ramble as long as you like. You’ll get a short summary with every point, and your full words are kept underneath." />}
        renderItem={({ item }) => (
          <Pressable style={({ pressed }) => [kit.card, { gap: 6 }, pressed && { backgroundColor: colors.surfacePressed }]}
            accessibilityRole="button" onPress={() => router.push({ pathname: '/notes/[id]', params: { id: item.id } })}>
            <View style={kit.between}>
              <Text style={[kit.heading, { flex: 1 }]} numberOfLines={2}>{item.title}</Text>
              {item.pinned && <Ionicons name="pin" size={15} color={colors.accent} />}
            </View>
            <Text style={kit.soft} numberOfLines={3}>{item.summary || item.transcript}</Text>
            <Text style={kit.faint}>
              {new Date(item.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
              {item.points.length ? ` · ${item.points.length} points` : ''}{item.actions.length ? ` · ${item.actions.length} to do` : ''}
            </Text>
          </Pressable>
        )}
      />
      <Sheet title="New note" visible={writing} close={() => setWriting(false)}>
        <TextInput style={[kit.input, { minHeight: 180, textAlignVertical: 'top' }]} value={text} onChangeText={setText} multiline autoFocus
          maxLength={24000} placeholder="Type or paste. It gets organised for you." placeholderTextColor={colors.textMuted} accessibilityLabel="Note text" />
        <Button kind="main" label={create.isPending ? 'Saving…' : 'Save'} disabled={create.isPending || text.trim().length < 2}
          onPress={() => create.mutate(text.trim(), {
            onSuccess: () => { setText(''); setWriting(false); },
            onError: e => showToast({ message: e.message }),
          })} />
      </Sheet>
    </ScreenShell>
  );
}
