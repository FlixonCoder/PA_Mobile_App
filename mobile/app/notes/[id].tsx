import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Share, Text, View } from 'react-native';

import { useNotes, useUpdateNote } from '@/api/queries/notes';
import { useCreateTask } from '@/api/queries/tasks';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button, Card, kit } from '@/components/ui/Kit';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { useUIStore } from '@/store/ui';
import { colors } from '@/theme/tokens';

export default function NoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const showToast = useUIStore(s => s.showToast);
  const { data: notes = [], isLoading } = useNotes();
  const update = useUpdateNote();
  const createTask = useCreateTask();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  const note = notes.find(n => n.id === id);

  if (!note) {
    return (
      <ScreenShell>
        <ScreenHeader title="Note" showBack />
        {!isLoading && <EmptyState icon="document-outline" title="Note not found" description="It may have been deleted." />}
      </ScreenShell>
    );
  }
  const fail = () => showToast({ message: 'That didn’t save. Try again.' });
  const plain = [note.title, note.summary, ...note.points.map(p => `• ${p}`), ...note.actions.map(a => `☐ ${a}`)].filter(Boolean).join('\n');

  return (
    <ScreenShell>
      <ScreenHeader title="Note" showBack rightSlot={
        <View style={{ flexDirection: 'row', gap: 16 }}>
          <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel={note.pinned ? 'Unpin' : 'Pin'}
            onPress={() => update.mutate({ id, pinned: !note.pinned }, { onError: fail })}>
            <Ionicons name={note.pinned ? 'pin' : 'pin-outline'} size={21} color={note.pinned ? colors.accent : colors.textSecondary} />
          </Pressable>
          <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Share" onPress={() => void Share.share({ message: plain })}>
            <Ionicons name="share-outline" size={21} color={colors.textSecondary} />
          </Pressable>
          <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Delete" onPress={() => {
            update.mutate({ id, deleted_at: new Date().toISOString() }, {
              onError: fail,
              onSuccess: () => {
                router.back();
                showToast({ message: 'Note deleted', undoLabel: 'Undo', onUndo: () => update.mutate({ id, deleted_at: null }) });
              },
            });
          }}>
            <Ionicons name="trash-outline" size={21} color={colors.textSecondary} />
          </Pressable>
        </View>
      } />
      <ScrollView contentContainerStyle={kit.page}>
        <Text style={[kit.sheetTitle, { fontSize: 26 }]}>{note.title}</Text>
        <Text style={kit.faint}>{new Date(note.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</Text>
        {note.summary ? <Text style={[kit.body, { fontSize: 16, lineHeight: 25 }]}>{note.summary}</Text> : null}
        {note.points.length > 0 && (
          <Card title="Every point">
            {note.points.map((p, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: 10 }}>
                <Text style={[kit.body, { color: colors.accent }]}>•</Text>
                <Text style={[kit.body, { flex: 1 }]} selectable>{p}</Text>
              </View>
            ))}
          </Card>
        )}
        {note.actions.length > 0 && (
          <Card title="To do">
            {note.actions.map(a => (
              <View key={a} style={kit.between}>
                <Text style={[kit.body, { flex: 1 }]}>{a}</Text>
                <Button small label={added.includes(a) ? 'Added' : 'Add task'} disabled={added.includes(a)} onPress={() => {
                  setAdded([...added, a]);
                  createTask.mutate({ title: a.slice(0, 300), notes: `From note: ${note.title}` }, {
                    onError: () => { setAdded(list => list.filter(x => x !== a)); fail(); },
                  });
                }} />
              </View>
            ))}
          </Card>
        )}
        <Card>
          <Pressable style={kit.between} onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }}>
            <Text style={kit.heading}>Your exact words</Text>
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
          </Pressable>
          {open && <Text style={kit.soft} selectable>{note.transcript}</Text>}
        </Card>
      </ScrollView>
    </ScreenShell>
  );
}
