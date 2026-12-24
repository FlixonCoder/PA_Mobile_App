import { Ionicons } from '@expo/vector-icons';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { Signal, Wordmark } from '@/components/Signal';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  useWindowDimensions,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';

import { isSupabaseConfigured, supabase } from '@/api/supabase';

import { colors } from '@/theme/tokens';

export default function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSignIn() {
    if (submitting) return;
    setErrorMsg(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setErrorMsg('Enter your email and password.');
      return;
    }
    if (!isSupabaseConfigured) {
      setErrorMsg('Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in mobile/.env.');
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password,
      });
      if (error) {
        setErrorMsg(error.message);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  }

  const { width, height } = useWindowDimensions();
  const wide = width >= 900;
  const [visible, setVisible] = useState(false);
  const [focus, setFocus] = useState('');
  const passwordField = useRef<React.ComponentRef<typeof TextInput>>(null);
  const signalSize = wide
    ? Math.min(740, width * 0.52, height * 0.88)
    : Math.max(176, Math.min(355, width * 0.9, height * 0.39));

  return (
    <ScreenShell>
      <KeyboardAvoidingView style={styles.flex} behavior="padding" automaticOffset>
        <ScrollView
          contentContainerStyle={[styles.page, { paddingHorizontal: wide ? 54 : 24 }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.header, wide && { paddingTop: 28 }]}>
            <Wordmark size={wide ? 35 : 29} />
            <View style={styles.privacy}>
              <Ionicons name="lock-closed-outline" size={15} color={colors.textSecondary} />
              <Text style={styles.privateText}>Private access</Text>
            </View>
          </View>
          <View style={[styles.stage, wide && styles.wide]}>
            <View style={{ marginVertical: wide ? 0 : -signalSize * 0.065 }}>
              <Signal size={signalSize} />
            </View>
            <View style={[styles.form, wide && { maxWidth: 398 }]}>
              <Text style={[styles.title, wide && styles.wideTitle]}>Welcome back</Text>
              <Text style={[styles.subtitle, wide && { textAlign: 'left' }]}>
                Sign in to your personal AI assistant.
              </Text>
              <Text style={styles.label}>Email</Text>
              <View style={[styles.field, focus === 'email' && styles.active]}>
                <Ionicons name="mail-outline" size={20} color={colors.textMuted} />
                <TextInput
                  accessibilityLabel="Email" style={styles.input} placeholder="you@example.com"
                  autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address"
                  placeholderTextColor={colors.textMuted} value={email} onChangeText={setEmail}
                  onFocus={() => setFocus('email')} onBlur={() => setFocus('')}
                  returnKeyType="next" onSubmitEditing={() => passwordField.current?.focus()}
                  editable={!submitting}
                />
              </View>
              <Text style={styles.label}>Password</Text>
              <View style={[styles.field, focus === 'password' && styles.active]}>
                <Ionicons name="key-outline" size={20} color={colors.textMuted} />
                <TextInput
                  accessibilityLabel="Password" style={styles.input} ref={passwordField}
                  secureTextEntry={!visible} autoComplete="current-password" autoCapitalize="none"
                  placeholder="Enter your password" placeholderTextColor={colors.textMuted}
                  value={password} onChangeText={setPassword} onSubmitEditing={handleSignIn}
                  onFocus={() => setFocus('password')} onBlur={() => setFocus('')}
                  editable={!submitting}
                />
                <Pressable accessibilityLabel={visible ? 'Hide password' : 'Show password'}
                  accessibilityRole="button" onPress={() => setVisible(!visible)} hitSlop={10}>
                  <Ionicons name={visible ? 'eye-off-outline' : 'eye-outline'} size={21} color={colors.textSecondary} />
                </Pressable>
              </View>
              {errorMsg && <Text accessibilityRole="alert" style={styles.error}>{errorMsg}</Text>}
              <Pressable
                style={({ pressed }) => [styles.button, (pressed || submitting) && { opacity: 0.78 }]}
                accessibilityRole="button" onPress={handleSignIn} disabled={submitting}
              >
                {submitting ? <ActivityIndicator color={colors.ctaText} /> : (
                  <>
                    <Text style={styles.buttonText}>Sign in</Text>
                    <Ionicons name="arrow-forward" size={20} color={colors.ctaText} />
                  </>
                )}
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  page: { flexGrow: 1, paddingBottom: 38 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 14 },
  privacy: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  privateText: { color: colors.textSecondary, fontSize: 13 },
  stage: { flex: 1, flexGrow: 1, flexBasis: 'auto', flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  wide: { flexDirection: 'row', gap: '4%', paddingRight: '4%' },
  form: { width: '100%', maxWidth: 422, flexShrink: 1 },
  title: { fontFamily: 'SpaceGrotesk', fontSize: 33, letterSpacing: -1.4, color: colors.text, textAlign: 'center' },
  wideTitle: { textAlign: 'left', fontSize: 42, letterSpacing: -1.8 },
  subtitle: { color: colors.textSecondary, fontSize: 16, lineHeight: 23, textAlign: 'center', marginTop: 6, marginBottom: 28 },
  label: { color: '#DCE5F8', fontSize: 14, fontWeight: '500', marginBottom: 9 },
  field: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 55,
    backgroundColor: colors.surface, borderRadius: 15, borderColor: colors.borderStrong, borderWidth: 1, marginBottom: 20,
  },
  active: { borderColor: colors.accent },
  input: { color: colors.text, flex: 1, height: 52, fontSize: 16, outlineWidth: 0, minWidth: 0 },
  button: {
    backgroundColor: colors.ctaBg, flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center',
    borderRadius: 15, minHeight: 55, marginTop: 8,
  },
  buttonText: { fontFamily: 'SpaceGrotesk', fontSize: 17, color: colors.ctaText, letterSpacing: -0.4 },
  error: { color: colors.danger, fontSize: 14, marginBottom: 10 },
});
