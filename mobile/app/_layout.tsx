import { SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk/700Bold';
import { useFonts } from 'expo-font';
import { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack, useRootNavigationState, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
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
import { nativeVoice } from '@/lib/nativeVoice';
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
            void registerPushTokenForSession();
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

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!nextSession) {
        nativeVoice?.stopSpeech();
        nativeVoice?.disable();
      }
      if (active) {
        setSession(nextSession);
      }
    });

    const unsubCache = queryClient.getQueryCache().subscribe(() => {
      void persistQueryCache(queryClient);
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
      subscription.subscription.unsubscribe();
      unsubCache();
      unsubNotifications();
    };
  }, [setBackendStatus]);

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
      <QueryClientProvider client={queryClient}>
        <StatusBar style="light" />
        <AuthGate />
      </QueryClientProvider>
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
