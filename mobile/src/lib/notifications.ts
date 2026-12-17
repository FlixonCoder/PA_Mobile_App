import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { sendReminderAction } from '@/api/briefing';
import { isSupabaseConfigured, supabase } from '@/api/supabase';

const REMINDER_CATEGORY = 'reminder_actions';

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
}

export async function setupAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;

  await Notifications.setNotificationChannelAsync('reminders', {
    name: 'Reminders',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'default',
    vibrationPattern: [0, 250, 250, 250],
  });
  await Notifications.setNotificationChannelAsync('briefings', {
    name: 'Daily Briefings',
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: 'default',
  });
  await Notifications.setNotificationChannelAsync('alerts', {
    name: 'System Alerts',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'default',
  });

  await Notifications.setNotificationCategoryAsync(REMINDER_CATEGORY, [
    {
      identifier: 'snooze',
      buttonTitle: 'Snooze 15m',
      options: { opensAppToForeground: false },
    },
    {
      identifier: 'complete',
      buttonTitle: 'Complete',
      options: { opensAppToForeground: false },
    },
  ]);
}

export async function registerPushTokenForSession(): Promise<string | null> {
  if (Platform.OS === 'web' || !isSupabaseConfigured || !Device.isDevice) {
    return null;
  }

  try {
    await setupAndroidNotificationChannels();
    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== 'granted') {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== 'granted') {
      return null;
    }

    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const tokenResp = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId: String(projectId) } : undefined,
    );
    const expoToken = tokenResp.data;
    if (!expoToken) return null;

    const { data: userData } = await supabase.auth.getUser();
    const userId = userData.user?.id;
    if (!userId) return null;

    await supabase.from('push_tokens').upsert(
      {
        user_id: userId,
        expo_token: expoToken,
        device_label: Device.modelName || Platform.OS,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: 'expo_token' },
    );
    return expoToken;
  } catch {
    return null;
  }
}

export function subscribeToNotificationActions(
  onNavigate?: (route: string) => void,
): () => void {
  if (Platform.OS === 'web') {
    return () => {};
  }

  const sub = Notifications.addNotificationResponseReceivedListener((response) => {
    const actionId = response.actionIdentifier;
    const data = response.notification.request.content.data as Record<string, unknown> | undefined;

    if (actionId === 'snooze' || actionId === 'complete') {
      const targetType = data?.target_type;
      const targetId = data?.target_id;
      if (
        (targetType === 'task' || targetType === 'event') &&
        typeof targetId === 'string' &&
        targetId
      ) {
        void supabase.auth.getSession().then(({ data: sessionData }) => {
          const token = sessionData.session?.access_token;
          if (!token) return;
          return sendReminderAction(token, {
            target_type: targetType,
            target_id: targetId,
            action: actionId,
            snooze_minutes: 15,
          }).catch(() => {});
        });
      }
      return;
    }

    if (typeof data?.route === 'string' && data.route && onNavigate) {
      onNavigate(data.route);
    }
  });

  return () => sub.remove();
}
