import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { useProfile } from '@/api/queries/profile';
import { Signal } from '@/components/Signal';
import { colors } from '@/theme/tokens';

export const prompts = [
  { label: 'My day', text: "What's on my plate today?", icon: 'sunny-outline', tint: '#FFD090' },
  { label: 'Find time', text: 'Find me an hour tomorrow', icon: 'time-outline', tint: '#91D8FF' },
  { label: 'Catch up', text: 'Summarize my recent important mail', icon: 'mail-outline', tint: '#C0ADFF' },
  { label: 'Priorities', text: 'Which project should I focus on next?', icon: 'layers-outline', tint: '#80E1CE' },
] as const;

export function Welcome({ send, listen }: { send: (prompt: string) => void; listen: () => void }) {
  const { data } = useProfile();
  const { width, height } = useWindowDimensions();
  const size = Math.min(width * 0.92, 420, Math.max(182, height * 0.39));
  const firstName = data?.display_name?.trim().split(/\s+/)[0];
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return (
    <View style={styles.welcome}>
      <Pressable accessibilityRole="button" accessibilityLabel="Dictate a message" onPress={listen}
        style={{ marginVertical: -size * 0.055 }}>
        <Signal size={size} />
      </Pressable>
      <Text style={styles.title}>{hello}{firstName ? ', ' + firstName : ''}</Text>
      <Text style={styles.subtitle}>What can I help with?</Text>
      <View style={styles.grid}>
        {prompts.map(p => (
          <Pressable
            key={p.label} onPress={() => send(p.text)} accessibilityRole="button"
            accessibilityHint={p.text}
            style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.surfacePressed }]}
          >
            <Ionicons name={p.icon} size={19} color={p.tint} />
            <Text style={styles.label}>{p.label}</Text>
            <Ionicons name="arrow-up-outline" size={15} color={colors.textMuted} style={styles.arrow} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  welcome: { alignItems: 'center', width: '100%', alignSelf: 'center', maxWidth: 500, paddingVertical: 10 },
  title: { color: colors.text, fontFamily: 'SpaceGrotesk', fontSize: 28, letterSpacing: -1, textAlign: 'center' },
  subtitle: { color: colors.textSecondary, fontSize: 16, marginTop: 4, marginBottom: 22 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, width: '100%' },
  action: {
    flexBasis: '46%', flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 9,
    paddingHorizontal: 13, minHeight: 54, borderRadius: 16, backgroundColor: colors.surface,
    borderWidth: 1, borderColor: colors.border,
  },
  arrow: { transform: [{ rotate: '45deg' }] },
  label: { color: colors.text, fontSize: 14, fontWeight: '500', flex: 1 },
});
