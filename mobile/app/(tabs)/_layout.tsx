import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors } from '@/theme/tokens';

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, 8);
  // A side rail on computers and large tablets, a bottom bar on phones.
  const wide = useWindowDimensions().width >= 800;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarActiveBackgroundColor: wide ? colors.surfacePressed : undefined,
        tabBarPosition: wide ? 'left' : 'bottom',
        tabBarVariant: 'uikit',
        tabBarLabelPosition: wide ? 'beside-icon' : 'below-icon',
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarLabelStyle: wide
          ? { fontSize: 14, fontWeight: '600' }
          : { fontSize: 11, fontWeight: '600', marginTop: -2 },
        tabBarStyle: wide ? {
          backgroundColor: colors.bgSubtle,
          borderRightWidth: StyleSheet.hairlineWidth,
          borderRightColor: colors.border,
          minWidth: 196,
          maxWidth: 196,
          paddingTop: 14,
        } : {
          backgroundColor: colors.bgSubtle,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.border,
          height: 58 + bottomPad,
          paddingTop: 6,
          paddingBottom: bottomPad,
        },
      }}
    >
      <Tabs.Screen
        name="chat"
        options={{
          title: 'tabs',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'pulse' : 'pulse-outline'}
              size={size - 1}
              color={typeof color === 'string' ? color : colors.text}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="tasks"
        options={{
          title: 'Tasks',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'checkmark-circle' : 'checkmark-circle-outline'}
              size={size - 1}
              color={typeof color === 'string' ? color : colors.text}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="calendar"
        options={{
          title: 'Calendar',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'calendar' : 'calendar-outline'}
              size={size - 1}
              color={typeof color === 'string' ? color : colors.text}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="projects"
        options={{
          title: 'Projects',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'folder' : 'folder-outline'}
              size={size - 1}
              color={typeof color === 'string' ? color : colors.text}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="more"
        options={{
          title: 'More',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'grid' : 'grid-outline'}
              size={size - 2}
              color={typeof color === 'string' ? color : colors.text}
            />
          ),
        }}
      />
    </Tabs>
  );
}
