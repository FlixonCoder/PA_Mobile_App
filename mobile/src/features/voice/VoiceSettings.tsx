import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';

import { Button, Chip, Sheet, kit } from '@/components/ui/Kit';
import type { useVoice } from '@/features/chat/useVoice';
import { nativeVoice, type AccessKind, type PhoneAccess } from '@/lib/nativeVoice';
import { colors } from '@/theme/tokens';

import type { Conversation } from './useConversation';

/** Permission state, refreshed when the user comes back from Android settings. */
export function useAccess(active = true): PhoneAccess | null {
  const [access, setAccess] = useState<PhoneAccess | null>(null);
  useEffect(() => {
    if (!nativeVoice || !active) return;
    const read = () => setAccess(nativeVoice!.access());
    read();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') read(); });
    return () => sub.remove();
  }, [active]);
  return access;
}

export function AccessRow({ kind, title, why, granted }: {
  kind: AccessKind; title: string; why: string; granted?: boolean;
}) {
  return (
    <View style={kit.row}>
      <Ionicons name={granted ? 'checkmark-circle' : 'ellipse-outline'} size={22}
        color={granted ? colors.success : colors.textMuted} />
      <View style={{ flex: 1 }}>
        <Text style={kit.body}>{title}</Text>
        <Text style={kit.soft}>{why}</Text>
      </View>
      {!granted && <Button small label="Allow" onPress={() => nativeVoice?.openAccess(kind)} />}
    </View>
  );
}

export function VoiceSettings({ visible, close, jarvis, voice }: {
  visible: boolean; close: () => void; jarvis: Conversation; voice: ReturnType<typeof useVoice>;
}) {
  const access = useAccess(visible);
  const [keen, setKeen] = useState(1);
  useEffect(() => { if (visible && nativeVoice) setKeen(nativeVoice.sensitivity()); }, [visible]);
  return (
    <Sheet title="Hey Jarvis" visible={visible} close={close}>
      <Text style={kit.soft}>
        Say “Hey Jarvis” and carry straight on, like “Hey Jarvis, move my lab to four”. After an
        answer, just reply. You don’t need to say it again.
      </Text>
      {jarvis.auto
        ? <Button label="Stop listening" icon="stop" onPress={() => { jarvis.off(); close(); }} />
        : <Button kind="main" label="Start listening" icon="radio" onPress={() => { voice.silence(); void jarvis.listen(); close(); }} />}

      <Text style={kit.heading}>How easily it wakes</Text>
      <View style={kit.wrap}>
        {['Strict', 'Normal', 'Keen'].map((label, i) => (
          <Chip key={label} label={label} on={keen === i}
            onPress={() => { setKeen(i); nativeVoice?.setSensitivity(i); }} />
        ))}
      </View>
      <Text style={kit.faint}>Use Keen in noisy rooms. Use Strict if it wakes by mistake.</Text>

      <View style={kit.line} />
      <View style={kit.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="Preview voice" hitSlop={8}
          onPress={() => voice.speaking === 'preview' ? voice.silence() : voice.preview()}>
          <Ionicons name={voice.speaking === 'preview' ? 'stop-circle' : 'play-circle'} color={colors.accent} size={36} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={kit.body}>{voice.voiceName}</Text>
          <Text style={kit.soft}>Speaking voice</Text>
        </View>
        {voice.voiceCount > 1 && ([-1, 1] as const).map(step => (
          <Pressable key={step} accessibilityRole="button" hitSlop={8}
            accessibilityLabel={step === 1 ? 'Next voice' : 'Previous voice'} onPress={() => voice.cycleVoice(step)}>
            <Ionicons name={step === 1 ? 'chevron-forward' : 'chevron-back'} color={colors.accent} size={23} />
          </Pressable>
        ))}
      </View>

      <View style={kit.line} />
      <AccessRow kind="battery" granted={access?.battery} title="Keep running in the background"
        why="Without this, some phones stop Jarvis after a while." />

      <View style={kit.line} />
      <Text style={kit.heading}>When your phone is locked</Text>
      <Text style={kit.soft}>
        Jarvis can add tasks, events, notes, meals, and water. It won’t read out, change, or delete
        anything until you unlock. Listening for the phrase happens on your phone. What you say after
        it goes to your server and Groq. Listening uses extra battery and needs turning on again
        after a restart.
      </Text>
    </Sheet>
  );
}
