import { Ionicons } from '@expo/vector-icons';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { Signal } from '@/components/Signal';
import { colors, radius } from '@/theme/tokens';

import type { Conversation } from './useConversation';

const TITLE: Record<string, string> = {
  command: 'Listening', note: 'Go on, I’m writing it down', thinking: 'Thinking',
  saving: 'Saving your idea', speaking: 'Speaking',
};

/** Full-screen view of a spoken turn. The answer stays on screen while it is read out. */
export function ConversationPanel({ voice }: { voice: Conversation }) {
  const { width, height } = useWindowDimensions();
  const { wake } = voice;
  const mic = wake === 'command' || wake === 'note';
  return (
    <ScrollView contentContainerStyle={styles.panel}>
      <Signal size={Math.min(width * 0.8, height * 0.38, 380)} listening={mic} />
      <Text style={styles.title} accessibilityLiveRegion="polite">{TITLE[wake] ?? 'Getting ready'}</Text>
      {mic && (
        <View style={styles.meter} accessibilityLabel="Microphone input level">
          <View style={[styles.fill, { width: `${voice.meter * 100}%` }]} />
        </View>
      )}
      {wake === 'speaking' && !!voice.heard && <Text style={styles.heard}>“{voice.heard}”</Text>}
      {wake === 'speaking' && <Text style={styles.answer}>{voice.answer}</Text>}
      <Text style={styles.hint}>
        {wake === 'note' ? 'Take your time. Pause for four seconds or tap Done.'
          : wake === 'command' ? 'Just pause when you’re finished. Say “go to sleep” to end.'
            : wake === 'speaking' ? 'Say “Hey Jarvis” to interrupt.' : ' '}
      </Text>
      <View style={styles.row}>
        <Pressable style={styles.quiet} onPress={voice.cancel} accessibilityRole="button">
          <Text style={styles.quietText}>{wake === 'note' ? 'Discard' : 'Close'}</Text>
        </Pressable>
        {(mic || wake === 'speaking') && (
          <Pressable style={styles.done} onPress={voice.finish} accessibilityRole="button">
            <Ionicons name={mic ? 'checkmark' : 'mic'} size={18} color={colors.ctaText} />
            <Text style={styles.doneText}>{mic ? 'Done' : 'Reply now'}</Text>
          </Pressable>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  panel: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  title: { color: colors.text, fontFamily: 'SpaceGrotesk', fontSize: 24, textAlign: 'center' },
  meter: { width: 160, height: 4, borderRadius: 2, backgroundColor: colors.surfaceElevated, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2, backgroundColor: colors.accent },
  heard: { color: colors.textMuted, fontSize: 14, lineHeight: 20, textAlign: 'center', maxWidth: 420 },
  answer: { color: colors.text, fontSize: 18, lineHeight: 26, textAlign: 'center', maxWidth: 460 },
  hint: { color: colors.textSecondary, fontSize: 14, textAlign: 'center' },
  row: { flexDirection: 'row', gap: 12, marginTop: 8 },
  quiet: {
    minHeight: 48, paddingHorizontal: 22, borderRadius: radius.pill, justifyContent: 'center',
    borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.surface,
  },
  quietText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  done: {
    minHeight: 48, paddingHorizontal: 22, borderRadius: radius.pill, flexDirection: 'row',
    alignItems: 'center', gap: 8, backgroundColor: colors.ctaBg,
  },
  doneText: { color: colors.ctaText, fontSize: 15, fontWeight: '700' },
});
