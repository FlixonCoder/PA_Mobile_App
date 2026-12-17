import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useUIStore } from '@/store/ui';
import { colors, radius } from '@/theme/tokens';

export function ToastBanner() {
  const toast = useUIStore((s) => s.toast);
  const clearToast = useUIStore((s) => s.clearToast);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => {
      clearToast();
    }, 6000);
    return () => clearTimeout(timer);
  }, [toast, clearToast]);

  if (!toast) return null;

  return (
    <View style={styles.wrapper} pointerEvents="box-none">
      <View style={styles.banner}>
        <Text style={styles.message} numberOfLines={2}>
          {toast.message}
        </Text>
        {toast.onUndo ? (
          <Pressable
            style={styles.undoBtn}
            onPress={() => {
              const fn = toast.onUndo;
              clearToast();
              fn?.();
            }}
          >
            <Text style={styles.undoText}>{toast.undoLabel ?? 'Undo'}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 84,
    zIndex: 100,
    alignItems: 'center',
  },
  banner: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 10,
    elevation: 6,
  },
  message: {
    flex: 1,
    color: colors.text,
    fontSize: 13,
    fontWeight: '500',
  },
  undoBtn: {
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  undoText: {
    color: colors.ctaText,
    fontSize: 12,
    fontWeight: '700',
  },
});
