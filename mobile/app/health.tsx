import { Ionicons } from '@expo/vector-icons';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import {
  foodRows, readMeal, readMealPhoto, suggestTargets, useHealthActions, useHealthGoals, useHealthWeek,
  type BodyStats,
} from '@/api/queries/health';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bar, Button, Card, Chip, Sheet, kit, Toggle } from '@/components/ui/Kit';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { ScreenShell } from '@/components/ui/ScreenShell';
import { ConversationPanel } from '@/features/voice/ConversationPanel';
import { useConversation } from '@/features/voice/useConversation';
import {
  ACTIVITIES, DEFAULT_GOALS, MEALS, byDay, dayKey, exerciseKcal, foodStreak, hours, mealFor, shiftDay, totals,
} from '@/lib/health';
import { setWaterNudges, wantsWaterNudges } from '@/lib/phoneSync';
import { useUIStore } from '@/store/ui';
import { colors } from '@/theme/tokens';
import type { FoodItem, HealthGoals, HealthLog, Meal } from '@/types/db';

const MACROS = [
  { key: 'protein_g', label: 'Protein', color: '#80E1CE' },
  { key: 'carbs_g', label: 'Carbs', color: '#FFD090' },
  { key: 'fat_g', label: 'Fat', color: '#C0ADFF' },
  { key: 'fibre_g', label: 'Fibre', color: '#91D8FF' },
] as const;

type Metric = 'exercise' | 'sleep' | 'weight' | 'steps';
const METRICS: Record<Metric, { title: string; unit: string; hint: string; min: number; max: number }> = {
  exercise: { title: 'Log exercise', unit: 'minutes', hint: '30', min: 1, max: 600 },
  sleep: { title: 'Log sleep', unit: 'hours', hint: '7.5', min: 0.5, max: 20 },
  weight: { title: 'Log weight', unit: 'kg', hint: '68', min: 25, max: 300 },
  steps: { title: 'Log steps', unit: 'steps', hint: '6000', min: 1, max: 150000 },
};

export default function HealthScreen() {
  const router = useRouter();
  const showToast = useUIStore(s => s.showToast);
  const jarvis = useConversation();
  const today = dayKey(new Date());
  const [day, setDay] = useState(today);
  const { data: week = [], isLoading, error } = useHealthWeek(day);
  const { data: savedGoals, isSuccess: goalsLoaded } = useHealthGoals();
  const goals = { ...DEFAULT_GOALS, ...savedGoals };
  const { add, remove, saveGoals } = useHealthActions();

  const [text, setText] = useState('');
  const [reading, setReading] = useState(false);
  const [found, setFound] = useState<FoodItem[] | null>(null);
  const [meal, setMeal] = useState<Meal>('lunch');
  const [metric, setMetric] = useState<Metric | null>(null);
  const [setup, setSetup] = useState(false);
  const [nudges, setNudges] = useState(false);
  useEffect(() => { void wantsWaterNudges().then(setNudges); }, []);

  const days = useMemo(() => byDay(week), [week]);
  const logs = useMemo(() => days[day] ?? [], [days, day]);
  const sum = totals(logs);
  const left = Math.round(goals.kcal - sum.kcal);
  const streak = foodStreak(days, today);
  const lastWeight = [...week].reverse().find(l => l.kind === 'weight')?.amount ?? goals.weight_kg;

  /** Now for today, or noon when filling in an earlier day. */
  const stamp = () => day === today ? new Date().toISOString() : new Date(`${day}T12:00:00`).toISOString();
  const fail = (e: unknown) => showToast({ message: e instanceof Error ? e.message : 'That did not save. Try again.' });
  const save = async (rows: Partial<HealthLog>[]) => {
    try { await add.mutateAsync(rows); return true; } catch (e) { fail(e); return false; }
  };

  const review = (items: FoodItem[]) => {
    if (!items.length) { showToast({ message: 'I couldn’t find any food there. Try describing it.' }); return; }
    setMeal(mealFor(new Date().getHours()));
    setFound(items);
  };

  const describe = async () => {
    if (text.trim().length < 2 || reading) return;
    setReading(true);
    try { review(await readMeal(text.trim())); } catch (e) { fail(e); } finally { setReading(false); }
  };

  const photograph = async (camera: boolean) => {
    try {
      if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
        showToast({ message: 'Allow the camera in Android settings to photograph a meal.' });
        return;
      }
      const picked = await (camera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync)({
        mediaTypes: ['images'], quality: 0.8, exif: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      setReading(true);
      const { uri, width, height } = picked.assets[0];
      const small = await ImageManipulator.manipulate(uri)
        .resize(width >= height ? { width: Math.min(1024, width) } : { height: Math.min(1024, height) }).renderAsync();
      const file = await small.saveAsync({ format: SaveFormat.JPEG, compress: 0.7 });
      const photo = new File(file.uri);
      try { review(await readMealPhoto(await photo.arrayBuffer())); } finally { photo.delete(); }
    } catch (e) { fail(e); } finally { setReading(false); }
  };

  if (jarvis.talking) {
    return <ScreenShell><ConversationPanel voice={jarvis} /></ScreenShell>;
  }

  return (
    <ScreenShell>
      <ScreenHeader title="Health" subtitle={streak > 1 ? `${streak}-day logging streak` : undefined} showBack
        rightSlot={<Button small label="Targets" icon="options-outline" onPress={() => setSetup(true)} />} />
      <ScrollView contentContainerStyle={kit.page} keyboardShouldPersistTaps="handled">
        <View style={kit.between}>
          <Pressable hitSlop={12} accessibilityRole="button" accessibilityLabel="Previous day" onPress={() => setDay(shiftDay(day, -1))}>
            <Ionicons name="chevron-back" size={24} color={colors.accent} />
          </Pressable>
          <Text style={kit.heading}>{dayTitle(day, today)}</Text>
          <Pressable hitSlop={12} accessibilityRole="button" accessibilityLabel="Next day" disabled={day >= today}
            onPress={() => setDay(shiftDay(day, 1))} style={day >= today && { opacity: 0.25 }}>
            <Ionicons name="chevron-forward" size={24} color={colors.accent} />
          </Pressable>
        </View>

        {error ? <Text style={[kit.soft, { color: colors.warning }]}>Can’t load your health log. Check that the latest database update is installed.</Text> : null}
        {goalsLoaded && !savedGoals && (
          <Card title="Set your targets">
            <Text style={kit.soft}>Add your height, weight, and goal. Until then I’m using general targets.</Text>
            <Button kind="main" label="Set up" onPress={() => setSetup(true)} />
          </Card>
        )}

        <Card>
          <View style={kit.between}>
            <View>
              <Text style={kit.big}>{Math.round(sum.kcal)}</Text>
              <Text style={kit.soft}>of {goals.kcal} kcal</Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={[kit.heading, left < 0 && { color: colors.warning }]}>{Math.abs(left)} {left < 0 ? 'over' : 'left'}</Text>
              {sum.burned > 0 && <Text style={kit.soft}>{Math.round(sum.burned)} burned in exercise</Text>}
            </View>
          </View>
          <Bar value={sum.kcal} target={goals.kcal} cap height={12} />
          <View style={{ flexDirection: 'row', gap: 12 }}>
            {MACROS.map(m => (
              <View key={m.key} style={{ flex: 1, gap: 5 }}>
                <Text style={kit.faint}>{m.label}</Text>
                <Bar value={sum[m.key]} target={goals[m.key]} color={m.color} height={5} />
                <Text style={kit.faint}>{Math.round(sum[m.key])}/{goals[m.key]}g</Text>
              </View>
            ))}
          </View>
        </Card>

        <Card title="What did you eat?">
          <TextInput style={kit.input} value={text} onChangeText={setText} onSubmitEditing={() => void describe()}
            placeholder="2 rotis, a katori of dal and curd" placeholderTextColor={colors.textMuted}
            accessibilityLabel="Describe your meal" returnKeyType="done" maxLength={500} />
          <View style={kit.wrap}>
            <Button small kind="main" label={reading ? 'Reading…' : 'Add'} disabled={reading || text.trim().length < 2} onPress={() => void describe()} />
            <Button small label="Camera" icon="camera-outline" disabled={reading} onPress={() => void photograph(true)} />
            <Button small label="Photos" icon="image-outline" disabled={reading} onPress={() => void photograph(false)} />
            {jarvis.available && <Button small label="Say it" icon="mic-outline" onPress={() => void jarvis.talk()} />}
            {reading && <ActivityIndicator color={colors.accent} />}
          </View>
        </Card>

        <Card title="Water" right={<Text style={kit.soft}>{(sum.water / 1000).toFixed(2)} of {(goals.water_ml / 1000).toFixed(1)} L</Text>}>
          <Bar value={sum.water} target={goals.water_ml} color="#38BDF8" />
          <View style={kit.wrap}>
            {[250, 500, 750].map(ml => (
              <Button key={ml} small label={`+${ml} ml`} onPress={() => void save([{ kind: 'water', amount: ml, title: 'Water', logged_at: stamp() }])} />
            ))}
          </View>
          {jarvis.available && (
            <View style={kit.between}>
              <Text style={[kit.soft, { flex: 1 }]}>Remind me every 2 hours, 10 am to 8 pm</Text>
              <Toggle value={nudges} accessibilityLabel="Water reminders" trackColor={{ true: colors.accent, false: colors.surfacePressed }}
                onValueChange={on => { setNudges(on); void setWaterNudges(on).catch(fail); }} />
            </View>
          )}
        </Card>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <Tile icon="barbell-outline" label="Exercise" value={`${Math.round(sum.exercise)} min`} note={`of ${goals.exercise_min}`} onPress={() => setMetric('exercise')} />
          <Tile icon="moon-outline" label="Sleep" value={sum.sleep ? hours(sum.sleep) : '—'} note={`of ${hours(goals.sleep_min)}`} onPress={() => setMetric('sleep')} />
          <Tile icon="body-outline" label="Weight" value={sum.weight ?? lastWeight ? `${Number(sum.weight ?? lastWeight)} kg` : '—'} note={sum.weight ? 'today' : 'last'} onPress={() => setMetric('weight')} />
          <Tile icon="footsteps-outline" label="Steps" value={sum.steps ? sum.steps.toLocaleString() : '—'} note="add" onPress={() => setMetric('steps')} />
        </View>

        <Week days={days} end={day} target={goals.kcal} pick={setDay} />

        {isLoading ? <ActivityIndicator color={colors.accent} /> : logs.length ? (
          <Card title="Logged">
            {MEALS.map(m => {
              const items = logs.filter(l => l.kind === 'food' && l.meal === m.id);
              if (!items.length) return null;
              return (
                <View key={m.id} style={{ gap: 8 }}>
                  <View style={kit.between}>
                    <Text style={kit.faint}>{m.label}</Text>
                    <Text style={kit.faint}>{Math.round(items.reduce((n, i) => n + Number(i.kcal ?? 0), 0))} kcal</Text>
                  </View>
                  {items.map(l => <LogRow key={l.id} log={l} remove={() => remove.mutate(l.id, { onError: fail })} />)}
                </View>
              );
            })}
            {logs.filter(l => l.kind !== 'food').map(l => <LogRow key={l.id} log={l} remove={() => remove.mutate(l.id, { onError: fail })} />)}
          </Card>
        ) : (
          <EmptyState icon="restaurant-outline" title="Nothing logged yet" description="Type a meal, take a photo, or say “Hey Jarvis, I had two idlis and coffee”." />
        )}
        <Button label="Ask Jarvis how I’m doing" icon="chatbubble-ellipses-outline"
          onPress={() => router.push({ pathname: '/(tabs)/chat', params: { prefill: 'How am I doing on food, water, and exercise this week? What should I change?' } })} />
        <Text style={[kit.faint, { textAlign: 'center' }]}>Nutrition values are estimates for typical servings, not medical advice.</Text>
      </ScrollView>

      <Sheet title="Check your meal" visible={!!found} close={() => setFound(null)}>
        <View style={kit.wrap}>{MEALS.map(m => <Chip key={m.id} label={m.label} on={meal === m.id} onPress={() => setMeal(m.id)} />)}</View>
        {found?.map((item, i) => (
          <FoodEditor key={i} item={item} change={next => setFound(found.map((f, j) => j === i ? next : f))}
            remove={() => setFound(found.length > 1 ? found.filter((_, j) => j !== i) : null)} />
        ))}
        <Button kind="main" disabled={add.isPending} label={`Save ${Math.round(found?.reduce((n, i) => n + i.kcal, 0) ?? 0)} kcal`}
          onPress={() => void (async () => {
            if (found && await save(foodRows(found, meal, stamp()))) { setFound(null); setText(''); }
          })()} />
      </Sheet>

      {metric && (
        <MetricSheet metric={metric} close={() => setMetric(null)} save={async (value, title) => {
          const amount = metric === 'sleep' ? Math.round(value * 60) : value;
          const extra = metric === 'exercise' ? { kcal: exerciseKcal(title, value, Number(lastWeight) || null), estimated: true } : {};
          if (await save([{ kind: metric, amount, title, logged_at: stamp(), ...extra }])) setMetric(null);
        }} />
      )}
      {setup && (
        <GoalSheet goals={goals} close={() => setSetup(false)} save={async next => {
          try { await saveGoals.mutateAsync(next); setSetup(false); } catch (e) { fail(e); }
        }} />
      )}
    </ScreenShell>
  );
}

function dayTitle(day: string, today: string) {
  if (day === today) return 'Today';
  if (day === shiftDay(today, -1)) return 'Yesterday';
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function Tile({ icon, label, value, note, onPress }: {
  icon: React.ComponentProps<typeof Ionicons>['name']; label: string; value: string; note: string; onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}, ${value}. Add`}
      style={({ pressed }) => [kit.card, { flexBasis: '46%', flexGrow: 1, gap: 6 }, pressed && { backgroundColor: colors.surfacePressed }]}>
      <View style={kit.between}>
        <View style={kit.row}><Ionicons name={icon} size={17} color={colors.accent} /><Text style={kit.soft}>{label}</Text></View>
        <Ionicons name="add" size={18} color={colors.textMuted} />
      </View>
      <Text style={[kit.heading, { fontSize: 20 }]}>{value}</Text>
      <Text style={kit.faint}>{note}</Text>
    </Pressable>
  );
}

function LogRow({ log, remove }: { log: HealthLog; remove: () => void }) {
  const amount = Number(log.amount ?? 0);
  const detail = log.kind === 'food' ? log.quantity
    : log.kind === 'water' ? `${amount} ml` : log.kind === 'sleep' ? hours(amount)
      : log.kind === 'weight' ? `${amount} kg` : log.kind === 'steps' ? `${amount.toLocaleString()} steps` : `${amount} min`;
  const name = log.title || log.kind[0].toUpperCase() + log.kind.slice(1);
  return (
    <View style={kit.between}>
      <View style={{ flex: 1 }}>
        <Text style={kit.body}>{name[0].toUpperCase() + name.slice(1)}</Text>
        <Text style={kit.faint}>{detail}{log.kind === 'food' ? ` · ${Math.round(Number(log.protein_g ?? 0))}g protein${log.estimated ? ' · estimate' : ''}` : ''}</Text>
      </View>
      {log.kcal ? <Text style={kit.soft}>{log.kind === 'exercise' ? '−' : ''}{Math.round(Number(log.kcal))}</Text> : null}
      <Pressable onPress={remove} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Delete ${name}`}>
        <Ionicons name="trash-outline" size={17} color={colors.textMuted} />
      </Pressable>
    </View>
  );
}

function Week({ days, end, target, pick }: {
  days: Record<string, HealthLog[]>; end: string; target: number; pick: (day: string) => void;
}) {
  const keys = Array.from({ length: 7 }, (_, i) => shiftDay(end, i - 6));
  const values = keys.map(k => totals(days[k] ?? []).kcal);
  const top = Math.max(target * 1.15, ...values, 1);
  const height = 92;
  return (
    <Card title="Calories, last 7 days">
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View pointerEvents="none" style={{
          position: 'absolute', left: 0, right: 0, top: height - (target / top) * height + 18,
          borderTopWidth: 1, borderStyle: 'dashed', borderColor: colors.accentBorder,
        }} />
        {keys.map((k, i) => (
          <Pressable key={k} style={{ flex: 1, alignItems: 'center', gap: 5 }} onPress={() => pick(k)}
            accessibilityRole="button" accessibilityLabel={`${k}, ${Math.round(values[i])} calories`}>
            <Text style={[kit.faint, { fontSize: 10, height: 13 }]}>{values[i] ? Math.round(values[i]) : ''}</Text>
            <View style={{ height, justifyContent: 'flex-end', width: '70%' }}>
              <View style={{ height: Math.max(3, (values[i] / top) * height), borderRadius: 5, backgroundColor: k === end ? colors.accent : colors.surfacePressed }} />
            </View>
            <Text style={kit.faint}>{new Date(`${k}T12:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' })}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={kit.faint}>Dashed line is your target of {target} kcal.</Text>
    </Card>
  );
}

function FoodEditor({ item, change, remove }: { item: FoodItem; change: (next: FoodItem) => void; remove: () => void }) {
  const [base] = useState(item);
  const [factor, setFactor] = useState(1);
  const scale = (f: number) => {
    setFactor(f);
    const by = (n: number) => Math.round(n * f * 10) / 10;
    change({
      ...item, quantity: f === 1 ? base.quantity : `${base.quantity} × ${f}`, kcal: by(base.kcal), protein_g: by(base.protein_g),
      carbs_g: by(base.carbs_g), fat_g: by(base.fat_g), fibre_g: by(base.fibre_g),
    });
  };
  return (
    <View style={[kit.card, { backgroundColor: colors.bgSubtle }]}>
      <View style={kit.between}>
        <View style={{ flex: 1 }}>
          <Text style={kit.body}>{item.title[0].toUpperCase() + item.title.slice(1)}</Text>
          <Text style={kit.faint}>{item.quantity} · P {Math.round(item.protein_g)} · C {Math.round(item.carbs_g)} · F {Math.round(item.fat_g)}{item.estimated ? ' · estimate' : ''}</Text>
        </View>
        <Text style={kit.heading}>{Math.round(item.kcal)}</Text>
        <Pressable onPress={remove} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Remove ${item.title}`}>
          <Ionicons name="close-circle" size={20} color={colors.textMuted} />
        </Pressable>
      </View>
      <View style={kit.wrap}>
        {[0.5, 1, 1.5, 2].map(f => <Chip key={f} label={f === 1 ? 'As is' : `× ${f}`} on={factor === f} onPress={() => scale(f)} />)}
      </View>
    </View>
  );
}

function MetricSheet({ metric, close, save }: {
  metric: Metric; close: () => void; save: (value: number, title: string) => Promise<void>;
}) {
  const info = METRICS[metric];
  const [value, setValue] = useState('');
  const [activity, setActivity] = useState(ACTIVITIES[0]);
  const [busy, setBusy] = useState(false);
  const number = Number(value.replace(',', '.'));
  const ok = value !== '' && number >= info.min && number <= info.max;
  return (
    <Sheet title={info.title} visible close={close}>
      {metric === 'exercise' && (
        <View style={kit.wrap}>{ACTIVITIES.map(a => <Chip key={a} label={a} on={activity === a} onPress={() => setActivity(a)} />)}</View>
      )}
      <View style={kit.row}>
        <TextInput style={[kit.input, { flex: 1 }]} value={value} onChangeText={setValue} keyboardType="decimal-pad" autoFocus
          placeholder={info.hint} placeholderTextColor={colors.textMuted} accessibilityLabel={`${info.title} in ${info.unit}`} />
        <Text style={kit.soft}>{info.unit}</Text>
      </View>
      {value !== '' && !ok && <Text style={[kit.soft, { color: colors.warning }]}>Enter between {info.min} and {info.max} {info.unit}.</Text>}
      <Button kind="main" label="Save" disabled={!ok || busy} onPress={() => {
        setBusy(true);
        void save(number, metric === 'exercise' ? activity : '').finally(() => setBusy(false));
      }} />
    </Sheet>
  );
}

function GoalSheet({ goals, close, save }: {
  goals: Omit<HealthGoals, 'user_id' | 'updated_at'>; close: () => void; save: (next: Partial<HealthGoals>) => Promise<void>;
}) {
  const [form, setForm] = useState({
    sex: goals.sex ?? 'male', age: String(goals.age ?? ''), height: String(goals.height_cm ?? ''),
    weight: String(goals.weight_kg ?? ''), activity: goals.activity, goal: goals.goal,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const stats: BodyStats = {
    sex: form.sex, age: Number(form.age), height_cm: Number(form.height), weight_kg: Number(form.weight),
    activity: form.activity, goal: form.goal,
  };
  const ok = stats.age! >= 13 && stats.age! <= 100 && stats.height_cm! >= 100 && stats.height_cm! <= 250
    && stats.weight_kg! >= 25 && stats.weight_kg! <= 300;
  const field = (key: 'age' | 'height' | 'weight', label: string) => (
    <View style={{ flex: 1, gap: 6 }}>
      <Text style={kit.faint}>{label}</Text>
      <TextInput style={kit.input} value={form[key]} keyboardType="decimal-pad" accessibilityLabel={label}
        onChangeText={v => setForm({ ...form, [key]: v })} />
    </View>
  );
  return (
    <Sheet title="Your targets" visible close={close}>
      <View style={kit.wrap}>
        {(['male', 'female'] as const).map(s => <Chip key={s} label={s === 'male' ? 'Male' : 'Female'} on={form.sex === s} onPress={() => setForm({ ...form, sex: s })} />)}
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>{field('age', 'Age')}{field('height', 'Height, cm')}{field('weight', 'Weight, kg')}</View>
      <Text style={kit.faint}>How active are most of your days?</Text>
      <View style={kit.wrap}>
        {([['sedentary', 'Mostly sitting'], ['light', 'Lightly active'], ['moderate', 'Active'], ['active', 'Very active']] as const)
          .map(([id, label]) => <Chip key={id} label={label} on={form.activity === id} onPress={() => setForm({ ...form, activity: id })} />)}
      </View>
      <Text style={kit.faint}>What are you aiming for?</Text>
      <View style={kit.wrap}>
        {([['lose', 'Lose slowly'], ['maintain', 'Stay the same'], ['gain', 'Gain']] as const)
          .map(([id, label]) => <Chip key={id} label={label} on={form.goal === id} onPress={() => setForm({ ...form, goal: id })} />)}
      </View>
      {problem ? <Text style={[kit.soft, { color: colors.warning }]}>{problem}</Text> : null}
      <Button kind="main" label={busy ? 'Working it out…' : 'Set my targets'} disabled={!ok || busy} onPress={() => void (async () => {
        setBusy(true);
        setProblem('');
        try { await save({ ...stats, ...await suggestTargets(stats) }); }
        catch (e) { setProblem(e instanceof Error ? e.message : 'Try again.'); }
        finally { setBusy(false); }
      })()} />
      <Text style={kit.faint}>Targets use a standard formula and never go below what your body needs at rest. Ask a doctor or dietitian if you have a health condition.</Text>
    </Sheet>
  );
}
