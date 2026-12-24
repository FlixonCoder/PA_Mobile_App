import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { EmptyState } from '@/components/ui/EmptyState';
import { Bar, Button, Card, Chip, Sheet, kit, Toggle } from '@/components/ui/Kit';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { AccessRow, useAccess } from '@/features/voice/VoiceSettings';
import { clock, limitStreak, readFocus, suggestApps, type FocusRules, type UsageDay } from '@/lib/focus';
import { hours } from '@/lib/health';
import { desktop, device, nativeVoice, plainError } from '@/lib/nativeVoice';
import { useUIStore } from '@/store/ui';
import { colors } from '@/theme/tokens';

const LENGTHS = [25, 50, 90, 120];
const LIMITS = [0, 15, 30, 45, 60, 90, 120];
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export default function FocusScreen() {
  const client = useQueryClient();
  const showToast = useUIStore(s => s.showToast);
  const access = useAccess();
  const { data: focus, isLoading } = useQuery({
    queryKey: ['focus', 'state'], enabled: !!nativeVoice, staleTime: 5000, refetchInterval: 30000,
    queryFn: async () => readFocus(await nativeVoice!.focusState()),
  });
  const { data: days = [] } = useQuery({
    queryKey: ['focus', 'days', access?.usage], enabled: !!access?.usage,
    queryFn: async () => JSON.parse(await nativeVoice!.usageDays(7)) as UsageDay[],
  });
  const { data: apps = [] } = useQuery({
    queryKey: ['focus', 'apps'], enabled: !!nativeVoice, staleTime: 600000,
    queryFn: () => nativeVoice!.installedApps(),
  });
  const [minutes, setMinutes] = useState(50);
  const [strict, setStrict] = useState(false);
  const [picker, setPicker] = useState(false);
  const [limitFor, setLimitFor] = useState<{ id: string; label: string } | null>(null);
  const [plan, setPlan] = useState(false);
  const [now, setNow] = useState(Date.now());
  const live = focus?.session && focus.session.until > now ? focus.session : null;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), focus?.session ? 1000 : 20000);
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') { setNow(Date.now()); void client.invalidateQueries({ queryKey: ['focus'] }); }
    });
    return () => { clearInterval(timer); sub.remove(); };
  }, [client, focus?.session]);

  if (!nativeVoice) {
    return (
      <ScreenShell>
        <ScreenHeader title="Focus" showBack />
        <EmptyState icon="phone-portrait-outline" title="Open this in the app" description="App limits and blocking need the Android or Windows app." />
      </ScreenShell>
    );
  }

  const act = async (work: () => Promise<void>) => {
    try { await work(); } catch (e) { showToast({ message: plainError(e, 'That did not work.') }); }
    void client.invalidateQueries({ queryKey: ['focus'] });
  };
  const rules: FocusRules = focus?.rules ?? { distracting: [], limits: {}, shorts: false, nudge: 0, schedules: [] };
  const change = (patch: Partial<FocusRules>) => act(() => nativeVoice!.setFocusRules(JSON.stringify({ ...rules, ...patch })));
  const label = (id: string) => apps.find(a => a.id === id)?.label ?? id.split('.').pop() ?? id;
  const today = focus?.today;
  const streak = limitStreak(days, rules.limits);
  const top = Math.max(1, ...days.map(d => d.screen_min));

  return (
    <ScreenShell>
      <ScreenHeader title="Focus" subtitle={streak > 1 ? `${streak} days within your limits` : undefined} showBack />
      <ScrollView contentContainerStyle={kit.page}>
        {access && (!access.usage || !access.guard) && (
          <Card title="Two permissions to turn on">
            <AccessRow kind="usage" granted={access.usage} title="Usage access" why="Lets me count minutes per app. Find tabs in the list and switch it on." />
            <AccessRow kind="guard" granted={access.guard} title="Focus guard" why="Lets me step in when you open a blocked app. Look under Installed or Downloaded apps." />
            {!access.guard && (
              <View style={kit.row}>
                <Text style={[kit.soft, { flex: 1 }]}>Does Android say “Restricted setting”? Open App info, tap ⋮ at the top, choose “Allow restricted settings”, and try again.</Text>
                <Button small label="App info" onPress={() => nativeVoice!.openAccess('app')} />
              </View>
            )}
          </Card>
        )}

        {live ? (
          <Card>
            <Text style={kit.soft}>{live.label}{live.strict ? ' · strict' : ''}</Text>
            <Text style={[kit.big, { fontSize: 52 }]}>{clock(live.until - now)}</Text>
            <Bar value={now - live.start} target={live.until - live.start} height={6} />
            {live.strict ? <Text style={kit.soft}>Strict sessions run until the timer ends.</Text>
              : <Button label="End session" onPress={() => void act(() => nativeVoice!.stopFocus())} />}
          </Card>
        ) : (
          <Card title="Start a focus session">
            <View style={kit.wrap}>{LENGTHS.map(m => <Chip key={m} label={`${m} min`} on={minutes === m} onPress={() => setMinutes(m)} />)}</View>
            <View style={kit.between}>
              <View style={{ flex: 1 }}>
                <Text style={kit.body}>Strict</Text>
                <Text style={kit.soft}>No extra minutes and no ending early</Text>
              </View>
              <Toggle value={strict} onValueChange={setStrict} accessibilityLabel="Strict session" trackColor={{ true: colors.accent, false: colors.surfacePressed }} />
            </View>
            <Button kind="main" icon="flash" label={`Focus for ${minutes} minutes`} onPress={() => {
              if (!rules.distracting.length) { setPicker(true); showToast({ message: 'Pick what to block first.' }); return; }
              void act(() => nativeVoice!.startFocus(minutes, strict, 'Focus'));
            }} />
          </Card>
        )}

        <Card title={desktop ? 'Apps and sites that distract me' : 'Apps that distract me'} right={<Button small label="Choose" onPress={() => setPicker(true)} />}>
          <Text style={kit.soft}>{rules.distracting.length
            ? rules.distracting.map(label).join(', ')
            : 'Blocked during focus sessions and quiet times. Nothing chosen yet.'}</Text>
          {desktop ? (
            <Text style={kit.faint}>A blocked site minimises your browser until you close that tab.</Text>
          ) : (
            <>
          <View style={kit.line} />
          <View style={kit.between}>
            <View style={{ flex: 1 }}>
              <Text style={kit.body}>Block Reels and Shorts</Text>
              <Text style={kit.soft}>Instagram, YouTube, Facebook, and Snapchat still open. Only the endless feed closes.</Text>
            </View>
            <Toggle value={rules.shorts} accessibilityLabel="Block Reels and Shorts" trackColor={{ true: colors.accent, false: colors.surfacePressed }}
              onValueChange={shorts => void change({ shorts })} />
          </View>
            </>
          )}
          <View style={kit.line} />
          <Text style={kit.body}>Nudge me when I’ve scrolled for</Text>
          <View style={kit.wrap}>
            {[0, 10, 15, 30].map(n => <Chip key={n} label={n ? `${n} min` : 'Off'} on={rules.nudge === n} onPress={() => void change({ nudge: n })} />)}
          </View>
        </Card>

        {isLoading ? <ActivityIndicator color={colors.accent} /> : today ? (
          <Card title="Today" right={desktop ? undefined : <Text style={kit.soft}>{today.pickups} pickups</Text>}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <View><Text style={[kit.big, { fontSize: 27 }]}>{hours(today.screen_min)}</Text><Text style={kit.soft}>on your {device}</Text></View>
              <View><Text style={[kit.big, { fontSize: 27, color: today.distracting_min > 60 ? colors.warning : colors.text }]}>{hours(today.distracting_min)}</Text><Text style={kit.soft}>distracted</Text></View>
              <View><Text style={[kit.big, { fontSize: 27, color: colors.success }]}>{hours(today.focus_min)}</Text><Text style={kit.soft}>focused</Text></View>
            </View>
            {today.apps.slice(0, 8).map(a => {
              const limit = rules.limits[a.id];
              return (
                <Pressable key={a.id} style={{ gap: 6 }} onPress={() => setLimitFor({ id: a.id, label: a.app })}
                  accessibilityRole="button" accessibilityLabel={`${a.app}, ${a.minutes} minutes. Set a daily limit`}>
                  <View style={kit.between}>
                    <Text style={[kit.body, { flex: 1 }]} numberOfLines={1}>{a.app}</Text>
                    <Text style={kit.soft}>{hours(a.minutes)}{limit ? ` of ${hours(limit)}` : ''}</Text>
                    <Ionicons name={limit ? 'hourglass' : 'hourglass-outline'} size={16} color={limit ? colors.accent : colors.textMuted} />
                  </View>
                  <Bar value={a.minutes} target={limit || Math.max(today.apps[0].minutes, 1)} cap={!!limit} height={5}
                    color={rules.distracting.includes(a.id) ? colors.warning : colors.accent} />
                </Pressable>
              );
            })}
            <Text style={kit.faint}>Tap an app to set a daily limit.</Text>
          </Card>
        ) : null}

        {days.length > 1 && (
          <Card title="Last 7 days">
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
              {[...days].reverse().map(d => (
                <View key={d.day} style={{ flex: 1, alignItems: 'center', gap: 5 }} accessible
                  accessibilityLabel={`${d.day}: ${d.screen_min} minutes, ${d.distracting_min} distracted`}>
                  <Text style={[kit.faint, { fontSize: 10 }]}>{(d.screen_min / 60).toFixed(1)}h</Text>
                  <View style={{ width: '70%', height: (d.screen_min / top) * 90 + 3, borderRadius: 5, overflow: 'hidden', backgroundColor: colors.surfacePressed, justifyContent: 'flex-end' }}>
                    <View style={{ height: (d.distracting_min / top) * 90, backgroundColor: colors.warning }} />
                  </View>
                  <Text style={kit.faint}>{new Date(`${d.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}</Text>
                </View>
              ))}
            </View>
            <Text style={kit.faint}>Orange is time in the apps you marked as distracting.</Text>
          </Card>
        )}

        <Card title="Quiet times" right={<Button small label="Add" onPress={() => setPlan(true)} />}>
          {rules.schedules.length ? rules.schedules.map((s, i) => (
            <View key={i} style={kit.between}>
              <View style={{ flex: 1 }}>
                <Text style={kit.body}>{s.start} to {s.end}</Text>
                <Text style={kit.soft}>{s.days.length === 7 ? 'Every day' : s.days.map(d => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d - 1]).join(', ')}</Text>
              </View>
              <Pressable hitSlop={10} accessibilityRole="button" accessibilityLabel="Delete this quiet time"
                onPress={() => void change({ schedules: rules.schedules.filter((_, j) => j !== i) })}>
                <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
              </Pressable>
            </View>
          )) : <Text style={kit.soft}>Block distracting apps at set times, like study hours or after 11 pm.</Text>}
        </Card>
      </ScrollView>

      {picker && <AppPicker apps={apps} chosen={rules.distracting.length ? rules.distracting : suggestApps(apps)}
        close={() => setPicker(false)} save={distracting => { setPicker(false); void change({ distracting }); }} />}
      <Sheet title={limitFor ? `${limitFor.label} each day` : ''} visible={!!limitFor} close={() => setLimitFor(null)}>
        <View style={kit.wrap}>
          {LIMITS.map(m => (
            <Chip key={m} label={m ? hours(m) : 'No limit'} on={(rules.limits[limitFor?.id ?? ''] ?? 0) === m} onPress={() => {
              if (!limitFor) return;
              const limits = { ...rules.limits };
              if (m) limits[limitFor.id] = m; else delete limits[limitFor.id];
              setLimitFor(null);
              void change({ limits });
            }} />
          ))}
        </View>
        <Text style={kit.soft}>When time is up it closes. You can add five minutes twice a day, after a ten-second pause.</Text>
      </Sheet>
      {plan && <PlanSheet close={() => setPlan(false)} save={s => { setPlan(false); void change({ schedules: [...rules.schedules, s] }); }} />}
    </ScreenShell>
  );
}

function AppPicker({ apps, chosen, close, save }: {
  apps: { id: string; label: string }[]; chosen: string[]; close: () => void; save: (ids: string[]) => void;
}) {
  const [ids, setIds] = useState(chosen);
  const [query, setQuery] = useState('');
  const [first] = useState(new Set(chosen));
  const shown = apps.filter(a => a.label.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)));
  return (
    <Sheet title="What distracts you?" visible close={close}>
      <TextInput style={kit.input} value={query} onChangeText={setQuery} placeholder="Search apps" placeholderTextColor={colors.textMuted} accessibilityLabel="Search apps" />
      <Button kind="main" label={`Save ${ids.length} ${ids.length === 1 ? 'app' : 'apps'}`} onPress={() => save(ids)} />
      {shown.slice(0, 80).map(a => {
        const on = ids.includes(a.id);
        return (
          <Pressable key={a.id} style={[kit.between, { minHeight: 40 }]} accessibilityRole="checkbox" accessibilityState={{ checked: on }}
            onPress={() => setIds(on ? ids.filter(i => i !== a.id) : [...ids, a.id])}>
            <Text style={[kit.body, { flex: 1 }]}>{a.label}</Text>
            <Ionicons name={on ? 'checkbox' : 'square-outline'} size={23} color={on ? colors.accent : colors.textMuted} />
          </Pressable>
        );
      })}
    </Sheet>
  );
}

function PlanSheet({ close, save }: { close: () => void; save: (s: FocusRules['schedules'][number]) => void }) {
  const [days, setDays] = useState([2, 3, 4, 5, 6]);
  const [start, setStart] = useState('21:00');
  const [end, setEnd] = useState('23:00');
  const valid = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const ok = days.length > 0 && valid(start) && valid(end) && start !== end;
  return (
    <Sheet title="New quiet time" visible close={close}>
      <View style={kit.wrap}>
        {DAYS.map((d, i) => (
          <Chip key={i} label={d} on={days.includes(i + 1)}
            onPress={() => setDays(days.includes(i + 1) ? days.filter(x => x !== i + 1) : [...days, i + 1].sort())} />
        ))}
      </View>
      <View style={kit.row}>
        <TextInput style={[kit.input, { flex: 1 }]} value={start} onChangeText={setStart} maxLength={5} accessibilityLabel="Start time, 24 hour" />
        <Text style={kit.soft}>to</Text>
        <TextInput style={[kit.input, { flex: 1 }]} value={end} onChangeText={setEnd} maxLength={5} accessibilityLabel="End time, 24 hour" />
      </View>
      <Text style={kit.faint}>Use 24-hour times like 21:00. An end before the start means the next morning.</Text>
      <Button kind="main" label="Save" disabled={!ok} onPress={() => save({ days, start, end, on: true })} />
    </Sheet>
  );
}
