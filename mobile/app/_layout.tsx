import { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { isBackendConfigured, pingHealth } from '@/api/backend';
import { isSupabaseConfigured, supabase } from '@/api/supabase';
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
  const setBackendStatus = useUIStore((s) => s.setBackendStatus);

  useEffect(() => {
    let active = true;

    if (!isSupabaseConfigured) {
      setInitializing(false);
    } else {
      supabase.auth
        .getSession()
        .then(({ data }) => {
          if (active) {
            setSession(data.session);
            setInitializing(false);
          }
        })
        .catch(() => {
          if (active) {
            setInitializing(false);
          }
        });
    }

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (active) {
        setSession(nextSession);
      }
    });

    if (isBackendConfigured) {
      setBackendStatus('warming');
      pingHealth()
        .then(() => setBackendStatus('online'))
        .catch(() => setBackendStatus('offline'));
    } else {
      setBackendStatus('offline');
    }

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [setBackendStatus]);

  useEffect(() => {
    if (initializing) return;

    const inAuthGroup = segments[0] === '(auth)';
    if (!session && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (session && inAuthGroup) {
      router.replace('/(tabs)/chat');
    }
  }, [initializing, session, segments, router]);

  if (initializing) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator size="large" color="#60A5FA" />
      </View>
    );
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: '#0B0D12' },
      }}
    />
  );
}

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <StatusBar style="light" />
      <AuthGate />
    </QueryClientProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0B0D12',
  },
});
