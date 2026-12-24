import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Toggle } from '@/components/ui/Kit';
import {
  DELETE_CONFIRMATION_PHRASE,
  deleteAllUserData,
  exportUserData,
} from '@/api/account';
import { BriefingKind, generateBriefing } from '@/api/briefing';
import { triggerGmailSync } from '@/api/gmail';
import {
  EMAIL_DIGESTS_KEY,
  EMAIL_PROPOSALS_KEY,
  GMAIL_STATUS_KEY,
  useGmailStatus,
} from '@/api/queries/gmail';
import {
  useCreateNewsSource,
  useDeleteNewsSource,
  useNewsSources,
  useToggleNewsSource,
} from '@/api/queries/news';
import { useProfile, useUpdateProfile } from '@/api/queries/profile';
import { useDeletedTasks, useRestoreTask } from '@/api/queries/tasks';
import { supabase } from '@/api/supabase';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import {
  getLocalLockConfig,
  saveAppLockPin,
  setLocalLockEnabled,
  setLocalLockTimeout,
} from '@/lib/lock';
import { clearPersistedQueryCache } from '@/lib/queryPersistence';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';

const TIMEZONE_PRESETS = [
  'Asia/Kolkata',
  'UTC',
  'Europe/London',
  'America/New_York',
  'Asia/Singapore',
];
const LOCK_TIMEOUTS = [0, 1, 2, 5, 15];

export default function SettingsScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: profile } = useProfile();
  const { data: gmailStatus } = useGmailStatus();
  const { data: newsSources = [] } = useNewsSources();
  const { data: deletedTasks = [] } = useDeletedTasks();
  const createNewsSource = useCreateNewsSource();
  const toggleNewsSource = useToggleNewsSource();
  const deleteNewsSource = useDeleteNewsSource();
  const updateProfile = useUpdateProfile();
  const restoreTask = useRestoreTask();
  const showToast = useUIStore((s) => s.showToast);

  const [displayName, setDisplayName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState('22:30');
  const [quietEnd, setQuietEnd] = useState('07:00');

  const [lockEnabled, setLockEnabled] = useState(false);
  const [lockTimeout, setLockTimeout] = useState(2);
  const [hasPin, setHasPin] = useState(false);
  const [newPin, setNewPin] = useState('');

  const [vipSendersText, setVipSendersText] = useState('');
  const [keywordsText, setKeywordsText] = useState('');
  const [excludePromotions, setExcludePromotions] = useState(true);
  const [excludeSocial, setExcludeSocial] = useState(true);
  const [excludeForums, setExcludeForums] = useState(true);
  const [syncingGmail, setSyncingGmail] = useState(false);

  const [newsTopicsText, setNewsTopicsText] = useState('');
  const [newSourceName, setNewSourceName] = useState('');
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [newSourceTopics, setNewSourceTopics] = useState('');
  const [newSourceSelector, setNewSourceSelector] = useState('');

  const [morningEnabled, setMorningEnabled] = useState(true);
  const [eveningEnabled, setEveningEnabled] = useState(true);
  const [weeklyEnabled, setWeeklyEnabled] = useState(true);
  const [morningTime, setMorningTime] = useState('07:00');
  const [eveningTime, setEveningTime] = useState('21:30');
  const [weeklyTime, setWeeklyTime] = useState('18:00');
  const [generatingBrief, setGeneratingBrief] = useState<BriefingKind | null>(null);

  const [exportingData, setExportingData] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingData, setDeletingData] = useState(false);

  useEffect(() => {
    if (!profile) return;
    setDisplayName(profile.display_name ?? '');
    setTimezone(profile.timezone || 'Asia/Kolkata');
    setQuietEnabled(Boolean(profile.settings?.quiet_hours?.enabled));
    setQuietStart(profile.settings?.quiet_hours?.start ?? '22:30');
    setQuietEnd(profile.settings?.quiet_hours?.end ?? '07:00');
    const triage = profile.settings?.triage;
    setVipSendersText((triage?.vip_senders ?? []).join(', '));
    setKeywordsText((triage?.keywords ?? []).join(', '));
    setExcludePromotions(triage?.exclude_promotions ?? true);
    setExcludeSocial(triage?.exclude_social ?? true);
    setExcludeForums(triage?.exclude_forums ?? true);
    setNewsTopicsText((profile.settings?.news_topics ?? []).join(', '));
    const brf = profile.settings?.briefings;
    setMorningEnabled(brf?.morning_enabled ?? true);
    setEveningEnabled(brf?.evening_enabled ?? true);
    setWeeklyEnabled(brf?.weekly_enabled ?? true);
    setMorningTime(brf?.morning_time ?? '07:00');
    setEveningTime(brf?.evening_time ?? '21:30');
    setWeeklyTime(brf?.weekly_time ?? '18:00');
  }, [profile]);

  useEffect(() => {
    void getLocalLockConfig().then((cfg) => {
      setLockEnabled(cfg.enabled);
      setLockTimeout(cfg.timeoutMinutes);
      setHasPin(cfg.hasPin);
    });
  }, []);

  async function handleSaveProfile() {
    await updateProfile.mutateAsync({
      display_name: displayName.trim() || null,
      timezone: timezone.trim() || 'Asia/Kolkata',
      settings: {
        ...(profile?.settings ?? {}),
        quiet_hours: {
          enabled: quietEnabled,
          start: quietStart.trim() || '22:30',
          end: quietEnd.trim() || '07:00',
        },
        lock_enabled: lockEnabled,
        lock_timeout_minutes: lockTimeout,
      },
    });
    showToast({ message: 'Settings saved' });
  }

  async function handleToggleLock(val: boolean) {
    setLockEnabled(val);
    await setLocalLockEnabled(val);
  }

  async function handleChangeTimeout(mins: number) {
    setLockTimeout(mins);
    await setLocalLockTimeout(mins);
  }

  async function handleSavePin() {
    if (!/^\d{4}$/.test(newPin.trim())) {
      showToast({ message: 'PIN must be 4 digits' });
      return;
    }
    await saveAppLockPin(newPin.trim());
    setHasPin(true);
    setNewPin('');
    showToast({ message: 'App Lock PIN saved' });
  }

  async function handleSaveTriage() {
    const parseList = (raw: string) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    await updateProfile.mutateAsync({
      display_name: displayName.trim() || null,
      timezone: timezone.trim() || 'Asia/Kolkata',
      settings: {
        ...(profile?.settings ?? {}),
        triage: {
          vip_senders: parseList(vipSendersText),
          keywords: parseList(keywordsText),
          exclude_promotions: excludePromotions,
          exclude_social: excludeSocial,
          exclude_forums: excludeForums,
        },
      },
    });
    showToast({ message: 'Gmail triage rules saved' });
  }

  async function handleSyncGmailNow() {
    if (syncingGmail) return;
    setSyncingGmail(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      const res = await triggerGmailSync(token);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: GMAIL_STATUS_KEY }),
        queryClient.invalidateQueries({ queryKey: EMAIL_DIGESTS_KEY }),
        queryClient.invalidateQueries({ queryKey: EMAIL_PROPOSALS_KEY }),
      ]);
      showToast({ message: `Gmail synced: ${res.ingested} digest(s)` });
    } catch (err) {
      await queryClient.invalidateQueries({ queryKey: GMAIL_STATUS_KEY });
      showToast({ message: err instanceof Error ? err.message : 'Gmail sync failed' });
    } finally {
      setSyncingGmail(false);
    }
  }

  async function handleSaveNewsTopics() {
    const topics = newsTopicsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await updateProfile.mutateAsync({
      display_name: displayName.trim() || null,
      timezone: timezone.trim() || 'Asia/Kolkata',
      settings: {
        ...(profile?.settings ?? {}),
        news_topics: topics,
      },
    });
    showToast({ message: 'News topics saved' });
  }

  async function handleAddNewsSource() {
    if (!newSourceName.trim() || !newSourceUrl.trim()) {
      showToast({ message: 'Source name and URL are required' });
      return;
    }
    const topics = newSourceTopics
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await createNewsSource.mutateAsync({
      name: newSourceName.trim(),
      url: newSourceUrl.trim(),
      topics,
      linkSelector: newSourceSelector.trim() || undefined,
    });
    setNewSourceName('');
    setNewSourceUrl('');
    setNewSourceTopics('');
    setNewSourceSelector('');
    showToast({ message: 'News source added' });
  }

  async function handleSaveBriefings() {
    await updateProfile.mutateAsync({
      display_name: displayName.trim() || null,
      timezone: timezone.trim() || 'Asia/Kolkata',
      settings: {
        ...(profile?.settings ?? {}),
        briefings: {
          morning_enabled: morningEnabled,
          evening_enabled: eveningEnabled,
          weekly_enabled: weeklyEnabled,
          morning_time: morningTime.trim() || '07:00',
          evening_time: eveningTime.trim() || '21:30',
          weekly_time: weeklyTime.trim() || '18:00',
        },
      },
    });
    showToast({ message: 'Briefing settings saved' });
  }

  async function handleRunBriefing(kind: BriefingKind) {
    if (generatingBrief) return;
    setGeneratingBrief(kind);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      await generateBriefing(token, kind, true);
      void queryClient.invalidateQueries({ queryKey: ['chat', 'messages'] });
      showToast({ message: `${kind} briefing posted to Chat` });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Briefing failed' });
    } finally {
      setGeneratingBrief(null);
    }
  }

  async function handleSignOut(scope: 'local' | 'global') {
    if (scope === 'global' && profile) {
      // Voice credentials live outside Supabase sessions, so they are revoked separately.
      await updateProfile.mutateAsync({
        settings: { ...profile.settings, voice_revoked_at: Math.floor(Date.now() / 1000) },
      }).catch(() => {});
    }
    queryClient.clear();
    await clearPersistedQueryCache();
    await supabase.auth.signOut({ scope });
  }

  async function handleExportAllData() {
    if (exportingData) return;
    setExportingData(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      const payload = await exportUserData(token);
      const totalItems = Object.values(payload.counts).reduce((acc, n) => acc + n, 0);
      const serialized = JSON.stringify(payload, null, 2);
      try {
        await Share.share({
          title: 'tabs-export.json',
          message: serialized,
        });
      } catch {
        // Web environments may not support native Share sheet; toast confirms export.
      }
      showToast({ message: `Exported ${totalItems} record(s) as JSON` });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Export failed' });
    } finally {
      setExportingData(false);
    }
  }

  async function handleDeleteAllData() {
    if (deletingData) return;
    if (deleteConfirmText.trim() !== DELETE_CONFIRMATION_PHRASE) {
      showToast({ message: `Type "${DELETE_CONFIRMATION_PHRASE}" to confirm` });
      return;
    }
    setDeletingData(true);
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        showToast({ message: 'Not signed in' });
        return;
      }
      await deleteAllUserData(token, deleteConfirmText.trim());
      queryClient.clear();
      await clearPersistedQueryCache();
      setDeleteConfirmText('');
      setShowDeleteConfirm(false);
      showToast({ message: 'All Tabs data permanently deleted' });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Deletion failed' });
    } finally {
      setDeletingData(false);
    }
  }

  return (
    <ScreenShell>
      <ScreenHeader title="Settings" subtitle="Profile, privacy & integrations" showBack />

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {/* Profile & Timezone (SET-01) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Profile & Timezone</Text>
          <Text style={styles.label}>Display Name</Text>
          <TextInput
            style={styles.input}
            value={displayName}
            onChangeText={setDisplayName}
            placeholder="Your name"
            placeholderTextColor="#6B7280"
          />

          <Text style={styles.label}>Timezone (CAL-08)</Text>
          <View style={styles.pillRow}>
            {TIMEZONE_PRESETS.map((tz) => (
              <Pressable
                key={tz}
                style={[styles.pill, timezone === tz && styles.pillActive]}
                onPress={() => setTimezone(tz)}
              >
                <Text style={[styles.pillText, timezone === tz && styles.pillTextActive]}>
                  {tz}
                </Text>
              </Pressable>
            ))}
          </View>
          <TextInput
            style={styles.input}
            value={timezone}
            onChangeText={setTimezone}
            placeholder="Asia/Kolkata"
            placeholderTextColor="#6B7280"
          />

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Quiet Hours</Text>
            <Toggle value={quietEnabled} onValueChange={setQuietEnabled} />
          </View>
          {quietEnabled ? (
            <View style={styles.twoCol}>
              <View style={styles.col}>
                <Text style={styles.label}>Start (HH:MM)</Text>
                <TextInput
                  style={styles.input}
                  value={quietStart}
                  onChangeText={setQuietStart}
                  placeholder="22:30"
                  placeholderTextColor="#6B7280"
                />
              </View>
              <View style={styles.col}>
                <Text style={styles.label}>End (HH:MM)</Text>
                <TextInput
                  style={styles.input}
                  value={quietEnd}
                  onChangeText={setQuietEnd}
                  placeholder="07:00"
                  placeholderTextColor="#6B7280"
                />
              </View>
            </View>
          ) : null}

          <Pressable style={styles.primaryBtn} onPress={() => void handleSaveProfile()}>
            <Text style={styles.primaryBtnText}>Save Profile & Quiet Hours</Text>
          </Pressable>
        </View>

        {/* App Lock (SET-06, AUTH-03) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>App Lock</Text>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Require unlock on launch/resume</Text>
            <Toggle value={lockEnabled} onValueChange={(v) => void handleToggleLock(v)} />
          </View>

          <Text style={styles.label}>Lock after background (minutes)</Text>
          <View style={styles.pillRow}>
            {LOCK_TIMEOUTS.map((m) => (
              <Pressable
                key={m}
                style={[styles.pill, lockTimeout === m && styles.pillActive]}
                onPress={() => void handleChangeTimeout(m)}
              >
                <Text style={[styles.pillText, lockTimeout === m && styles.pillTextActive]}>
                  {m === 0 ? 'Immediate' : `${m}m`}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.label}>
            {hasPin ? 'Change 4-digit fallback PIN' : 'Set 4-digit fallback PIN'}
          </Text>
          <View style={styles.pinRow}>
            <TextInput
              style={[styles.input, styles.pinInput]}
              value={newPin}
              onChangeText={setNewPin}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={4}
              placeholder="4 digits"
              placeholderTextColor="#6B7280"
            />
            <Pressable style={styles.secondaryBtn} onPress={() => void handleSavePin()}>
              <Text style={styles.secondaryBtnText}>Save PIN</Text>
            </Pressable>
          </View>
        </View>

        {/* Gmail Read-Only & Triage Rules (SET-02, MAIL-01/03/09) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Gmail (Read-Only)</Text>
          <Text style={styles.mutedText}>
            Status: {gmailStatus?.connected ? `${gmailStatus.status} (${gmailStatus.email ?? 'connected'})` : 'not connected'}
          </Text>
          {gmailStatus?.last_sync_at ? (
            <Text style={styles.mutedText}>
              Last sync: {new Date(gmailStatus.last_sync_at).toLocaleString()}
            </Text>
          ) : null}
          {gmailStatus?.status === 'needs_reauth' ? (
            <Text style={styles.dangerText}>
              Token expired/revoked — run `python ..\scripts\gmail_auth.py` in backend/.venv.
            </Text>
          ) : null}

          <View style={styles.pinRow}>
            <Pressable
              style={styles.secondaryBtn}
              onPress={() => void handleSyncGmailNow()}
              disabled={syncingGmail}
            >
              <Text style={styles.secondaryBtnText}>
                {syncingGmail ? 'Syncing...' : 'Sync Gmail Now'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.secondaryBtn}
              onPress={() => router.push('/mail')}
            >
              <Text style={styles.secondaryBtnText}>Open Mail Digest</Text>
            </Pressable>
          </View>

          <Text style={styles.label}>VIP Senders (comma-separated emails/names)</Text>
          <TextInput
            style={styles.input}
            value={vipSendersText}
            onChangeText={setVipSendersText}
            placeholder="boss@company.com, bank"
            placeholderTextColor="#6B7280"
          />

          <Text style={styles.label}>Priority Keywords (comma-separated)</Text>
          <TextInput
            style={styles.input}
            value={keywordsText}
            onChangeText={setKeywordsText}
            placeholder="invoice, flight, interview"
            placeholderTextColor="#6B7280"
          />

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Exclude Promotions</Text>
            <Toggle value={excludePromotions} onValueChange={setExcludePromotions} />
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Exclude Social</Text>
            <Toggle value={excludeSocial} onValueChange={setExcludeSocial} />
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Exclude Forums</Text>
            <Toggle value={excludeForums} onValueChange={setExcludeForums} />
          </View>

          <Pressable style={styles.primaryBtn} onPress={() => void handleSaveTriage()}>
            <Text style={styles.primaryBtnText}>Save Triage Rules</Text>
          </Pressable>
        </View>

        {/* News Topics & Sources (NEWS-01, NEWS-07, SET-03) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>News Topics & Sources</Text>
          <Text style={styles.label}>Topics (comma-separated)</Text>
          <TextInput
            style={styles.input}
            value={newsTopicsText}
            onChangeText={setNewsTopicsText}
            placeholder="AI, tech, finance, security"
            placeholderTextColor="#6B7280"
          />
          <Pressable style={styles.secondaryBtn} onPress={() => void handleSaveNewsTopics()}>
            <Text style={styles.secondaryBtnText}>Save News Topics</Text>
          </Pressable>

          <Text style={styles.label}>Add News Source</Text>
          <TextInput
            style={styles.input}
            value={newSourceName}
            onChangeText={setNewSourceName}
            placeholder="Source name (e.g. Ars Technica)"
            placeholderTextColor="#6B7280"
          />
          <TextInput
            style={styles.input}
            value={newSourceUrl}
            onChangeText={setNewSourceUrl}
            placeholder="https://arstechnica.com"
            placeholderTextColor="#6B7280"
            autoCapitalize="none"
          />
          <TextInput
            style={styles.input}
            value={newSourceTopics}
            onChangeText={setNewSourceTopics}
            placeholder="Source topics (optional, comma-separated)"
            placeholderTextColor="#6B7280"
          />
          <TextInput
            style={styles.input}
            value={newSourceSelector}
            onChangeText={setNewSourceSelector}
            placeholder="CSS link selector override (optional)"
            placeholderTextColor="#6B7280"
            autoCapitalize="none"
          />
          <Pressable style={styles.primaryBtn} onPress={() => void handleAddNewsSource()}>
            <Text style={styles.primaryBtnText}>Add News Source</Text>
          </Pressable>

          {newsSources.map((src) => (
            <View key={src.id} style={styles.trashRow}>
              <View style={styles.pinInput}>
                <Text style={styles.trashTitle} numberOfLines={1}>
                  {src.name} {!src.enabled ? '(disabled)' : ''}
                </Text>
                <Text style={styles.mutedText} numberOfLines={1}>
                  Failures: {src.failure_count}
                  {src.last_error ? ` · ${src.last_error}` : ''}
                </Text>
              </View>
              <Toggle
                value={src.enabled}
                onValueChange={(v) => void toggleNewsSource.mutateAsync({ id: src.id, enabled: v })}
              />
              <Pressable
                style={styles.restoreBtn}
                onPress={() => void deleteNewsSource.mutateAsync(src.id)}
              >
                <Text style={styles.dangerText}>✕</Text>
              </Pressable>
            </View>
          ))}
        </View>

        {/* Briefings & Notifications (BRF-01..06, NOT-04) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Briefings & Schedules</Text>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Morning Briefing ({morningTime})</Text>
            <Toggle value={morningEnabled} onValueChange={setMorningEnabled} />
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Evening Wrap-Up ({eveningTime})</Text>
            <Toggle value={eveningEnabled} onValueChange={setEveningEnabled} />
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Weekly Review ({weeklyTime})</Text>
            <Toggle value={weeklyEnabled} onValueChange={setWeeklyEnabled} />
          </View>

          <View style={styles.twoCol}>
            <View style={styles.col}>
              <Text style={styles.label}>Morning</Text>
              <TextInput
                style={styles.input}
                value={morningTime}
                onChangeText={setMorningTime}
                placeholder="07:00"
                placeholderTextColor="#6B7280"
              />
            </View>
            <View style={styles.col}>
              <Text style={styles.label}>Evening</Text>
              <TextInput
                style={styles.input}
                value={eveningTime}
                onChangeText={setEveningTime}
                placeholder="21:30"
                placeholderTextColor="#6B7280"
              />
            </View>
            <View style={styles.col}>
              <Text style={styles.label}>Weekly (Sun)</Text>
              <TextInput
                style={styles.input}
                value={weeklyTime}
                onChangeText={setWeeklyTime}
                placeholder="18:00"
                placeholderTextColor="#6B7280"
              />
            </View>
          </View>

          <Pressable style={styles.primaryBtn} onPress={() => void handleSaveBriefings()}>
            <Text style={styles.primaryBtnText}>Save Briefing Schedule</Text>
          </Pressable>

          <View style={styles.pillRow}>
            {(['morning', 'evening', 'weekly'] as BriefingKind[]).map((k) => (
              <Pressable
                key={k}
                style={styles.secondaryBtn}
                onPress={() => void handleRunBriefing(k)}
                disabled={generatingBrief !== null}
              >
                <Text style={styles.secondaryBtnText}>
                  {generatingBrief === k ? 'Running...' : `Run ${k}`}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Recently Deleted Tasks (TASK-12) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            Recently Deleted Tasks ({deletedTasks.length})
          </Text>
          {deletedTasks.length === 0 ? (
            <Text style={styles.mutedText}>No deleted tasks within 30-day retention.</Text>
          ) : (
            deletedTasks.map((t) => (
              <View key={t.id} style={styles.trashRow}>
                <Text style={styles.trashTitle} numberOfLines={1}>
                  {t.title}
                </Text>
                <Pressable
                  style={styles.restoreBtn}
                  onPress={() => void restoreTask.mutateAsync(t.id)}
                >
                  <Text style={styles.restoreText}>Restore</Text>
                </Pressable>
              </View>
            ))
          )}
        </View>

        {/* Data & Privacy (SET-05) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Data & Privacy</Text>
          <Pressable
            style={styles.secondaryBtn}
            onPress={() => void handleExportAllData()}
            disabled={exportingData}
          >
            <Text style={styles.secondaryBtnText}>
              {exportingData ? 'Exporting JSON...' : 'Export All Data (JSON)'}
            </Text>
          </Pressable>

          <Pressable
            style={styles.dangerBtn}
            onPress={() => setShowDeleteConfirm((prev) => !prev)}
          >
            <Text style={styles.dangerText}>
              {showDeleteConfirm ? 'Cancel Data Deletion' : 'Delete All Data'}
            </Text>
          </Pressable>

          {showDeleteConfirm ? (
            <View style={styles.deleteBox}>
              <Text style={styles.mutedText}>
                This permanently deletes all tasks, events, projects, chat history, memory facts,
                email digests, news, and briefings. Type {DELETE_CONFIRMATION_PHRASE} to confirm:
              </Text>
              <TextInput
                style={styles.input}
                value={deleteConfirmText}
                onChangeText={setDeleteConfirmText}
                placeholder={DELETE_CONFIRMATION_PHRASE}
                placeholderTextColor="#6B7280"
                autoCapitalize="characters"
              />
              <Pressable
                style={[
                  styles.dangerBtn,
                  deleteConfirmText.trim() !== DELETE_CONFIRMATION_PHRASE && styles.disabledBtn,
                ]}
                onPress={() => void handleDeleteAllData()}
                disabled={
                  deletingData || deleteConfirmText.trim() !== DELETE_CONFIRMATION_PHRASE
                }
              >
                <Text style={styles.dangerText}>
                  {deletingData ? 'Deleting...' : 'Confirm Permanent Delete'}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {/* Sessions (AUTH-04) */}
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Sessions</Text>
          <Pressable
            style={styles.dangerBtn}
            onPress={() => void handleSignOut('local')}
          >
            <Text style={styles.dangerText}>Sign Out This Device</Text>
          </Pressable>
          <Pressable
            style={styles.dangerBtn}
            onPress={() => void handleSignOut('global')}
          >
            <Text style={styles.dangerText}>Sign Out All Devices</Text>
          </Pressable>
        </View>
      </ScrollView>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: space.lg,
    paddingBottom: 60,
    gap: 14,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: 10,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    color: colors.text,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  pill: {
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  pillActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accentBorder,
  },
  pillText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  pillTextActive: {
    color: colors.accent,
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 2,
  },
  switchLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  twoCol: {
    flexDirection: 'row',
    gap: 10,
  },
  col: {
    flex: 1,
    gap: 6,
  },
  pinRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
  },
  pinInput: {
    flex: 1,
  },
  primaryBtn: {
    backgroundColor: colors.ctaBg,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    color: colors.ctaText,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  mutedText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  trashRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  trashTitle: {
    flex: 1,
    color: colors.text,
    fontSize: 13,
  },
  restoreBtn: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  restoreText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  dangerBtn: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
  },
  dangerText: {
    color: colors.danger,
    fontSize: 14,
    fontWeight: '700',
  },
  deleteBox: {
    gap: 8,
    paddingTop: 6,
  },
  disabledBtn: {
    opacity: 0.45,
  },
});
