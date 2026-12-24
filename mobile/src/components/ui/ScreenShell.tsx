import { ReactNode } from 'react';
import { StyleSheet, ViewStyle } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { Edge, SafeAreaView } from 'react-native-safe-area-context';

import { colors } from '@/theme/tokens';

interface ScreenShellProps {
  children: ReactNode;
  edges?: Edge[];
  style?: ViewStyle;
}

/**
 * Root safe-area container wrapping every tab and stack screen so headers and
 * bottom controls never collide with Android status bars, notches, or gesture bars.
 *
 * Android draws the app edge to edge and no longer shrinks it for the keyboard, so every screen
 * makes that space here. Without it the chat box sat behind the keyboard.
 */
export function ScreenShell({
  children,
  edges = ['top', 'bottom', 'left', 'right'],
  style,
}: ScreenShellProps) {
  return (
    <SafeAreaView style={[styles.shell, style]} edges={edges}>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={styles.fill}>
        {children}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shell: {
    flex: 1,
    backgroundColor: colors.bg,
  },
});
