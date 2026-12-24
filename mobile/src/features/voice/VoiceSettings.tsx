import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { AppState, Pressable, Text, TextInput, View } from 'react-native';

import { Button, Chip, Sheet, kit, Toggle } from '@/components/ui/Kit';
import type { useVoice } from '@/features/chat/useVoice';
import { microphoneAllowed } from '@/lib/appState';
import { allowAudio, desktop, device, nativeVoice, plainError, type AccessKind, type PhoneAccess } from '@/lib/nativeVoice';
import { useUIStore } from '@/store/ui';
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

/** Null where the system asks for the microphone by itself. */
function useMicrophone(active: boolean) {
  const [allowed, setAllowed] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!active) return;
    const read = () => { void microphoneAllowed().then(setAllowed); };
    read();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') read(); });
    return () => sub.remove();
  }, [active]);
  return allowed;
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
  const microphone = useMicrophone(visible);
  const showToast = useUIStore(s => s.showToast);
  const [keen, setKeen] = useState(1);
  useEffect(() => { if (visible && nativeVoice) setKeen(nativeVoice.sensitivity()); }, [visible]);
  return (
    <Sheet title="Hey Jarvis" visible={visible} close={close}>
      <Text style={kit.soft}>
        Say “Hey Jarvis” and carry straight on, like “Hey Jarvis, move my lab to four”. After an
        answer, just reply. You don’t need to say it again. To finish, say “go to sleep”, “that’s all”,
        or “thanks, Jarvis”.
      </Text>
      {microphone === false && (
        <View style={kit.row}>
          <Ionicons name="mic-off" size={22} color={colors.warning} />
          <View style={{ flex: 1 }}>
            <Text style={kit.body}>Microphone is off</Text>
            <Text style={kit.soft}>Jarvis can’t hear you until you allow it.</Text>
          </View>
          <Button small kind="main" label="Allow" onPress={() => {
            void allowAudio(false).catch(e => showToast({ message: plainError(e, 'Could not ask for the microphone.') }));
          }} />
        </View>
      )}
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
      <Text style={kit.faint}>
        On Normal and Keen, if Jarvis only half hears its name it checks the words on your server and
        stays silent unless you were calling. Strict never guesses. Use Keen in noisy rooms.
      </Text>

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
      {desktop ? <ComputerSettings /> : (
        <AccessRow kind="battery" granted={access?.battery} title="Keep running in the background"
          why="Without this, some phones stop Jarvis after a while." />
      )}

      <View style={kit.line} />
      <Text style={kit.heading}>When your {device} is locked</Text>
      <Text style={kit.soft}>
        Jarvis can add tasks, events, notes, meals, and water. It won’t read out, change, or delete
        anything until you unlock. Listening for the phrase happens on your {device}. What you say after
        it goes to your server and Groq.{desktop ? '' : ' Listening uses extra battery and needs turning on again after a restart.'}
      </Text>
    </Sheet>
  );
}

/** Only in the Windows app. */
function ComputerSettings() {
  const showToast = useUIStore(s => s.showToast);
  const [saved, setSaved] = useState({ startWithWindows: true, ringReminders: true, hotkey: '' });
  const [hotkey, setHotkey] = useState('');
  useEffect(() => { void desktop?.settings().then(s => { setSaved(s); setHotkey(s.hotkey); }); }, []);
  const change = async (patch: Partial<typeof saved>) => {
    try {
      await desktop?.changeSettings(patch);
      const now = await desktop?.settings();
      if (now) { setSaved(now); setHotkey(now.hotkey); }
    }
    catch (e) { showToast({ message: plainError(e, 'That didn’t save.') }); setHotkey(saved.hotkey); }
  };
  const toggle = (key: 'startWithWindows' | 'ringReminders', title: string, why: string) => (
    <View style={kit.between}>
      <View style={{ flex: 1 }}><Text style={kit.body}>{title}</Text><Text style={kit.soft}>{why}</Text></View>
      <Toggle value={saved[key]} accessibilityLabel={title} onValueChange={on => void change({ [key]: on })}
        trackColor={{ true: colors.accent, false: colors.surfacePressed }} />
    </View>
  );
  return (
    <>
      <Text style={kit.heading}>This computer</Text>
      {toggle('startWithWindows', 'Start with Windows', 'Jarvis waits in the tray, next to the clock.')}
      {toggle('ringReminders', 'Ring reminders here too', 'Your phone rings either way.')}
      <View style={kit.row}>
        <View style={{ flex: 1 }}><Text style={kit.body}>Shortcut to talk</Text><Text style={kit.soft}>Works from any app</Text></View>
        <TextInput style={[kit.input, { width: 170 }]} value={hotkey} onChangeText={setHotkey} accessibilityLabel="Shortcut to talk"
          onSubmitEditing={() => void change({ hotkey: hotkey.trim() })} />
        {hotkey.trim() !== saved.hotkey && <Button small label="Save" onPress={() => void change({ hotkey: hotkey.trim() })} />}
      </View>
    </>
  );
}
