export type Priority = 1 | 2 | 3 | 4;

export interface QuietHoursConfig {
  enabled: boolean;
  start: string; // HH:MM
  end: string;   // HH:MM
}

export interface GmailTriageSettings {
  vip_senders?: string[];
  include_labels?: string[];
  keywords?: string[];
  exclude_promotions?: boolean;
  exclude_social?: boolean;
  exclude_forums?: boolean;
}

export interface BriefingsConfig {
  morning_enabled?: boolean;
  evening_enabled?: boolean;
  weekly_enabled?: boolean;
  morning_time?: string;
  evening_time?: string;
  weekly_time?: string;
}

export interface ProfileSettings {
  default_persona?: 'assistant' | 'mentor' | 'critic' | 'motivator';
  quiet_hours?: QuietHoursConfig;
  lock_enabled?: boolean;
  lock_timeout_minutes?: number;
  triage?: GmailTriageSettings;
  news_topics?: string[];
  briefings?: BriefingsConfig;
  mail_check_times?: string[]; // HH:MM on the phone's clock, three a day
  voice_revoked_at?: number; // Seconds. Voice credentials issued before this stop working
}

export interface Profile {
  user_id: string;
  display_name: string | null;
  role: 'owner' | 'member';
  timezone: string;
  settings: ProfileSettings;
  created_at: string;
  updated_at: string;
}

export type ProjectStatus = 'not_started' | 'active' | 'paused' | 'done';

export interface ProjectLink {
  label: string;
  url: string;
}

export interface Project {
  id: string;
  user_id: string;
  title: string;
  icon: string | null;
  status: ProjectStatus;
  priority: Priority;
  start_date: string | null;
  due_date: string | null;
  tags: string[];
  links: ProjectLink[];
  props: Record<string, unknown>;
  archived: boolean;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
}

export type BlockType =
  | 'text'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'numbered'
  | 'todo'
  | 'quote'
  | 'callout'
  | 'divider'
  | 'code'
  | 'link';

export interface BlockContent {
  text?: string;
  checked?: boolean;
  language?: string;
  url?: string;
}

export interface ProjectBlock {
  id: string;
  project_id: string;
  user_id: string;
  parent_id: string | null;
  position: string;
  type: BlockType;
  content: BlockContent;
  created_at: string;
  updated_at: string;
}

export type TaskKind = 'task' | 'commitment';
export type TaskDirection = 'owed_by_me' | 'owed_to_me';
export type TaskStatus = 'todo' | 'in_progress' | 'done' | 'dropped';

export interface SubtaskItem {
  id: string;
  title: string;
  done: boolean;
}

export interface Task {
  id: string;
  user_id: string;
  project_id: string | null;
  kind: TaskKind;
  direction: TaskDirection | null;
  counterparty: string | null;
  title: string;
  notes: string | null;
  status: TaskStatus;
  priority: Priority;
  due_at: string | null;
  due_is_date_only: boolean;
  scheduled_start: string | null;
  scheduled_end: string | null;
  tags: string[];
  subtasks: SubtaskItem[];
  recurrence: string | null;
  remind_offsets: number[];
  source: 'manual' | 'ai' | 'email';
  source_ref: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CalendarEvent {
  id: string;
  user_id: string;
  project_id: string | null;
  title: string;
  description: string | null;
  location: string | null;
  start_at: string;
  end_at: string;
  all_day: boolean;
  recurrence: string | null;
  remind_offsets: number[];
  source: 'manual' | 'ai' | 'email';
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export type PersonaName = 'assistant' | 'mentor' | 'critic' | 'motivator';

export interface ActionCardData {
  type: 'action';
  action_id: string;
  tool: string;
  summary: string;
  args: Record<string, unknown>;
  risk: 'low' | 'high';
  tainted: boolean;
  status: 'proposed' | 'applied' | 'rejected' | 'expired' | 'undone' | 'failed';
  conflict_warning?: string | null;
}

export type MemoryCategory =
  | 'preference'
  | 'person'
  | 'goal'
  | 'routine'
  | 'decision'
  | 'profile'
  | 'commitment'
  | 'other';

export interface MemoryFact {
  id: string;
  user_id: string;
  category: MemoryCategory;
  statement: string;
  entity: string | null;
  importance: number;
  confidence: number;
  pinned: boolean;
  source_message_id: string | null;
  valid_from: string;
  valid_to: string | null;
  superseded_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface SearchSource {
  index: number;
  title: string;
  url: string;
  domain: string;
  snippet?: string;
}

export interface SourcesCardData {
  type: 'sources';
  query: string;
  sources: SearchSource[];
}

export interface NewsItemSummaryCard {
  id?: string;
  title: string;
  url: string;
  summary?: string | null;
  topics?: string[];
}

export interface NewsCardData {
  type: 'news';
  topic?: string | null;
  items: NewsItemSummaryCard[];
}

export interface BriefingCardData {
  type: 'briefing';
  kind: 'morning' | 'evening' | 'weekly';
  slot_date: string;
  stats?: {
    events?: number;
    due?: number;
    completed?: number;
    mail?: number;
    news?: number;
  };
}

/** A request for the phone itself, such as starting a focus session. Never stored. */
export interface DeviceCardData { type: 'device'; command: string; args: Record<string, unknown> }
export interface UndoCardData { type: 'undo'; summary: string }

export type ChatCard = ActionCardData | SourcesCardData | NewsCardData | BriefingCardData;

export interface ChatMessage {
  id: string;
  user_id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system_event';
  persona: PersonaName | null;
  content: string;
  cards: ChatCard[];
  status: 'streaming' | 'complete' | 'failed';
  client_msg_id: string | null;
  model: string | null;
  tier: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cached_tokens: number | null;
  in_summary: boolean;
  created_at: string;
}

export interface ConversationState {
  user_id: string;
  rolling_summary: string;
  summary_through_seq: number;
  active_persona: PersonaName;
  updated_at: string;
}

export interface GmailStatus {
  connected: boolean;
  status: 'not_connected' | 'active' | 'needs_reauth' | 'disabled';
  email?: string;
  scopes?: string[];
  last_sync_at?: string | null;
  last_error?: string | null;
}

export interface EmailDigest {
  id: string;
  user_id: string;
  gmail_message_id: string;
  thread_id: string | null;
  from_name: string | null;
  from_addr: string | null;
  subject: string | null;
  received_at: string;
  importance: 'high' | 'normal' | 'low';
  summary: string;
  action_items: string[];
  deadlines: string[];
  sender_type: string;
  injection_suspected: boolean;
  urgent?: boolean;
  urgent_reason?: string | null;
  confidence: number;
  expires_at: string;
  created_at: string;
}

export interface PendingActionRow {
  id: string;
  user_id: string;
  message_id: string | null;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  risk: 'low' | 'high';
  tainted: boolean;
  source: 'chat' | 'email' | 'briefing';
  status: 'proposed' | 'confirmed' | 'rejected' | 'expired' | 'applied' | 'undone' | 'failed';
  created_at: string;
}

export interface NewsSourceAdapter {
  strategy?: 'auto' | 'json' | 'dom' | 'selector';
  link_selector?: string | null;
  title_selector?: string | null;
  date_selector?: string | null;
  article_selector?: string | null;
  needs_js?: boolean;
}

export interface NewsSource {
  id: string;
  user_id: string;
  name: string;
  url: string;
  topics: string[];
  adapter: NewsSourceAdapter;
  enabled: boolean;
  failure_count: number;
  last_error: string | null;
  last_success_at: string | null;
  last_fetch_at: string | null;
  weight: number;
  created_at: string;
  updated_at: string;
}

export interface NewsItem {
  id: string;
  user_id: string;
  source_id: string | null;
  url: string;
  canonical_url: string;
  title: string;
  published_at: string | null;
  summary: string | null;
  topics: string[];
  score: number;
  fetched_at: string;
  expires_at: string;
}

export interface Note {
  id: string;
  user_id: string;
  title: string;
  summary: string;
  points: string[];
  actions: string[];
  transcript: string;
  tags: string[];
  source: 'voice' | 'chat' | 'manual';
  pinned: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export type Meal = 'breakfast' | 'lunch' | 'snack' | 'dinner';

export interface FoodItem {
  title: string;
  quantity: string;
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fibre_g: number;
  estimated: boolean;
}

export interface HealthLog {
  id: string;
  user_id: string;
  kind: 'food' | 'water' | 'exercise' | 'weight' | 'sleep' | 'steps';
  logged_at: string;
  title: string;
  meal: Meal | null;
  quantity: string | null;
  amount: number | null;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fibre_g: number | null;
  estimated: boolean;
}

export interface HealthGoals {
  user_id: string;
  sex: 'male' | 'female' | null;
  age: number | null;
  height_cm: number | null;
  weight_kg: number | null;
  activity: 'sedentary' | 'light' | 'moderate' | 'active';
  goal: 'lose' | 'maintain' | 'gain';
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fibre_g: number;
  water_ml: number;
  exercise_min: number;
  sleep_min: number;
  updated_at: string;
}
