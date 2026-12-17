import { ReactNode } from 'react';
import { StyleSheet, ViewStyle } from 'react-native';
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
 */
export function ScreenShell({
  children,
  edges = ['top', 'bottom', 'left', 'right'],
  style,
}: ScreenShellProps) {
  return (
    <SafeAreaView style={[styles.shell, style]} edges={edges}>
      {children}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    backgroundColor: colors.bg,
  },
});
