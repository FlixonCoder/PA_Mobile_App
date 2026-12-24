import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold';
import { useFonts } from 'expo-font';
import { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack, useRootNavigationState, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, View } from 'react-native';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { isBackendConfigured, pingHealth } from '@/api/backend';
import { postSyncOpen } from '@/api/chat';
import { flushOfflineTaskMutations } from '@/api/queries/tasks';
import { isSupabaseConfigured, supabase } from '@/api/supabase';
import { AppLockGate } from '@/components/AppLockGate';
import { ToastBanner } from '@/components/ToastBanner';
import {
  registerPushTokenForSession,
  subscribeToNotificationActions,
} from '@/lib/notifications';
import { desktop, nativeVoice } from '@/lib/nativeVoice';
import { DEFAULT_MAIL_TIMES, forgetPhone, setPushToken, syncPhone, syncReminders } from '@/lib/phoneSync';
import { hydrateQueryCache, persistQueryCache } from '@/lib/queryPersistence';
import { useUIStore } from '@/store/ui';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
    },
  },
});

function AuthGate() {
  const [session, setSession] = useState<Session | null>(null);
  const [initializing, setInitializing] = useState(true);
  const segments = useSegments();
  const router = useRouter();
  const rootNavState = useRootNavigationState();
  const setBackendStatus = useUIStore((s) => s.setBackendStatus);

  useEffect(() => {
    let active = true;

    void (async () => {
      await hydrateQueryCache(queryClient);

      if (!isSupabaseConfigured) {
        if (active) setInitializing(false);
      } else {
        try {
          const { data } = await supabase.auth.getSession();
          if (active) {
            setSession(data.session);
            setInitializing(false);
          }
          if (data.session) {
            void postSyncOpen(data.session.access_token).catch(() => {});
            void registerPushTokenForSession().then(setPushToken);
            const flushed = await flushOfflineTaskMutations();
            if (flushed > 0) {
              void queryClient.invalidateQueries({ queryKey: ['tasks'] });
            }
          }
        } catch {
          if (active) setInitializing(false);
        }
      }
    })();

    const { data: subscription } = supabase.auth.onAuthStateChange((event, nextSession) => {
      // Only a real sign-out clears the phone. Starting offline must keep alarms in place.
      if (event === 'SIGNED_OUT') {
        nativeVoice?.stopSpeech();
        void forgetPhone();
      }
      if (active) {
        setSession(nextSession);
      }
    });

    let alarmTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubCache = queryClient.getQueryCache().subscribe((event) => {
      void persistQueryCache(queryClient);
      // Any change to a task or event may move a reminder, so refresh the phone's alarms.
      if (event.type === 'updated' && event.action.type === 'success'
        && ['tasks', 'events'].includes(String(event.query.queryKey[0]))) {
        clearTimeout(alarmTimer);
        alarmTimer = setTimeout(() => { void syncReminders().catch(() => {}); }, 1500);
      }
    });
    const unsubNotifications = subscribeToNotificationActions();

    if (isBackendConfigured) {
      setBackendStatus('warming');
      pingHealth(65000)
        .then(() => setBackendStatus('online'))
        .catch(() => setBackendStatus('offline'));
    } else {
      setBackendStatus('offline');
    }

    return () => {
      active = false;
      clearTimeout(alarmTimer);
      subscription.subscription.unsubscribe();
      unsubCache();
      unsubNotifications();
    };
  }, [setBackendStatus]);

  const userId = session?.user.id;
  useEffect(() => {
    if (!nativeVoice || !userId) return;
    let last = 0;
    const refresh = async () => {
      if (AppState.currentState !== 'active' || Date.now() - last < 60_000) return;
      last = Date.now();
      const { data } = await supabase.from('profiles').select('settings').eq('user_id', userId).maybeSingle();
      const times = (data?.settings as { mail_check_times?: string[] } | null)?.mail_check_times;
      const recovered = await syncPhone(userId, times ?? DEFAULT_MAIL_TIMES);
      if (recovered) {
        void queryClient.invalidateQueries({ queryKey: ['notes'] });
        useUIStore.getState().showToast({ message: 'Finished saving an idea you spoke earlier.' });
      }
      // Android needs the app open to start the microphone, so this is where Jarvis comes back.
      if (AppState.currentState === 'active' && nativeVoice!.wantsListening() && nativeVoice!.status().wake === 'off') {
        await nativeVoice!.listen();
      }
    };
    const run = () => { void refresh().catch(() => {}); };
    run();
    const sub = AppState.addEventListener('change', run);
    return () => sub.remove();
  }, [userId]);

  useEffect(() => {
    if (!desktop || !userId) return;
    // The window is usually hidden, so it can't rely on being brought to the front to catch up.
    const refresh = () => { void queryClient.invalidateQueries(); };
    const offChanged = desktop.onChanged(refresh);
    const offOpen = desktop.onOpen((path) => {
      if (router.canDismiss()) router.dismissAll(); // Don't pile screens up in a window that is never closed.
      router.navigate(path as '/focus');
    });
    const timer = setInterval(() => { void syncPhone(userId).then(refresh).catch(() => {}); }, 5 * 60_000);
    return () => { offChanged(); offOpen(); clearInterval(timer); };
  }, [router, userId]);

  useEffect(() => {
    if (initializing || !rootNavState?.key) return;

    const firstSegment = segments[0];
    const inAuthGroup = firstSegment === '(auth)';
    const atRoot = (segments as string[]).length === 0;
    if (!session && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (session && (inAuthGroup || atRoot)) {
      router.replace('/(tabs)/chat');
    }
  }, [initializing, rootNavState?.key, session, segments, router]);

  return (
    <View style={styles.root}>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: '#070913' },
        }}
      />
      {initializing ? (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator size="large" color="#99C7FF" />
        </View>
      ) : null}
      <ToastBanner />
      <AppLockGate enabledForSession={Boolean(session)} />
    </View>
  );
}

export default function RootLayout() {
  const [loaded, error] = useFonts({ SpaceGrotesk: SpaceGrotesk_700Bold });
  if (!loaded && !error) return <View style={styles.root} />;
  return (
    <SafeAreaProvider>
      <KeyboardProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="light" />
        <AuthGate />
      </QueryClientProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#070913',
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#070913',
    zIndex: 50,
  },
});
