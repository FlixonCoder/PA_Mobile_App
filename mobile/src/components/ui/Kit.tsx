import { Ionicons } from '@expo/vector-icons';
import { ComponentProps, ReactNode } from 'react';
import {
  Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions,
  type StyleProp, type SwitchProps, type ViewStyle,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';

import { colors, radius } from '@/theme/tokens';

export type Icon = ComponentProps<typeof Ionicons>['name'];

export function Card({ title, right, children, style }: {
  title?: string; right?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[kit.card, style]}>
      {title ? <View style={kit.between}><Text style={kit.heading}>{title}</Text>{right}</View> : null}
      {children}
    </View>
  );
}

export function Button({ label, onPress, icon, kind = 'plain', disabled, small }: {
  label: string; onPress: () => void; icon?: Icon; kind?: 'main' | 'plain' | 'danger';
  disabled?: boolean; small?: boolean;
}) {
  const ink = kind === 'main' ? colors.ctaText : kind === 'danger' ? colors.danger : colors.text;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled }}
      style={({ pressed }) => [kit.button, small && kit.small, kind === 'main' && kit.main,
        (pressed || disabled) && { opacity: 0.6 }]}>
      {icon ? <Ionicons name={icon} size={small ? 16 : 19} color={ink} /> : null}
      <Text style={[kit.buttonText, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

export function Chip({ label, on, onPress }: { label: string; on?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }}
      style={[kit.chip, on && kit.chipOn]}>
      <Text style={[kit.chipText, on && { color: colors.accent }]}>{label}</Text>
    </Pressable>
  );
}

/** Progress toward a target. Goes amber past the target only when `cap` says more is worse. */
export function Bar({ value, target, color = colors.accent, cap, height = 8 }: {
  value: number; target: number; color?: string; cap?: boolean; height?: number;
}) {
  const share = target > 0 ? value / target : 0;
  return (
    <View style={[kit.track, { height, borderRadius: height / 2 }]}
      accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: Math.round(target), now: Math.round(value) }}>
      <View style={{
        width: `${Math.min(100, share * 100)}%`, height, borderRadius: height / 2,
        backgroundColor: cap && share > 1.05 ? colors.warning : color,
      }} />
    </View>
  );
}

/** A switch in the app's colours. The web default is teal, so the Windows app sets its own. */
export function Toggle(props: SwitchProps) {
  const web = Platform.OS === 'web' ? { activeThumbColor: colors.text, trackColor: { true: colors.accent, false: colors.surfacePressed } } : null;
  return <Switch {...props} {...web} />;
}

export function Sheet({ title, visible, close, children }: {
  title: string; visible: boolean; close: () => void; children: ReactNode;
}) {
  const { height, width } = useWindowDimensions();
  const wide = width >= 800; // A centred dialog on computers, a bottom sheet on phones.
  return (
    <Modal visible={visible} transparent animationType={wide ? 'fade' : 'slide'} onRequestClose={close}>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={{ flex: 1 }}>
        <Pressable style={[kit.backdrop, wide && StyleSheet.absoluteFill]} onPress={close} accessibilityLabel="Close" />
        <View style={[kit.sheet, { maxHeight: height * 0.86 }, wide && kit.dialog]}>
          <View style={kit.between}>
            <Text style={kit.sheetTitle}>{title}</Text>
            <Pressable onPress={close} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={23} color={colors.textSecondary} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14, paddingBottom: 28 }}>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export const kit = StyleSheet.create({
  page: { padding: 16, paddingBottom: 48, gap: 14, width: '100%', maxWidth: 640, alignSelf: 'center' },
  card: {
    backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, gap: 12,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  heading: { color: colors.text, fontSize: 16, fontWeight: '700' },
  body: { color: colors.text, fontSize: 15, lineHeight: 22 },
  soft: { color: colors.textSecondary, fontSize: 13.5, lineHeight: 19 },
  faint: { color: colors.textMuted, fontSize: 12.5 },
  big: { color: colors.text, fontFamily: 'SpaceGrotesk', fontSize: 34, letterSpacing: -1 },
  button: {
    minHeight: 46, paddingHorizontal: 18, borderRadius: radius.pill, flexDirection: 'row', gap: 8,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceElevated,
    borderWidth: 1, borderColor: colors.borderStrong,
  },
  small: { minHeight: 38, paddingHorizontal: 14 },
  main: { backgroundColor: colors.ctaBg, borderColor: colors.ctaBg },
  buttonText: { fontSize: 14.5, fontWeight: '700' },
  chip: {
    minHeight: 38, paddingHorizontal: 14, borderRadius: radius.pill, justifyContent: 'center',
    backgroundColor: colors.surfaceElevated, borderWidth: 1, borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.accentSoft, borderColor: colors.accentBorder },
  chipText: { color: colors.textSecondary, fontSize: 13.5, fontWeight: '600' },
  track: { backgroundColor: colors.surfaceElevated, overflow: 'hidden', width: '100%' },
  input: {
    minHeight: 48, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 11, color: colors.text,
    fontSize: 15, backgroundColor: colors.bgSubtle, borderWidth: 1, borderColor: colors.borderStrong,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(3, 5, 12, 0.7)' },
  sheet: {
    backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, gap: 16,
    borderWidth: 1, borderBottomWidth: 0, borderColor: colors.borderStrong,
    width: '100%', maxWidth: 640, alignSelf: 'center',
  },
  dialog: { marginVertical: 'auto', maxWidth: 560, borderRadius: 24, borderWidth: 1 },
  sheetTitle: { color: colors.text, fontFamily: 'SpaceGrotesk', fontSize: 21, flex: 1 },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
});
