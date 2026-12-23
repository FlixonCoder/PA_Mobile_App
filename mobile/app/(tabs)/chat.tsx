import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import { isBackendConfigured, pingHealth } from '@/api/backend';
import {
  stopChatGeneration,
  streamChatMessage,
  undoAction,
  updatePersona,
} from '@/api/chat';
import {
  CHAT_MESSAGES_KEY,
  CONVERSATION_STATE_KEY,
  useChatMessages,
  useChatRealtime,
  useConversationState,
} from '@/api/queries/chat';
import { useGmailStatus } from '@/api/queries/gmail';
import { projectBlocksQueryKey, useProjects } from '@/api/queries/projects';
import { supabase } from '@/api/supabase';
import { ActionCard } from '@/components/ActionCard';
import { SafeMarkdown } from '@/components/SafeMarkdown';
import { SourcesCard } from '@/components/SourcesCard';
import { Signal, Wordmark } from '@/components/Signal';
import { useVoice } from '@/features/chat/useVoice';
import { Welcome, prompts } from '@/features/chat/Welcome';
import { ScreenShell } from '@/components/ui/ScreenShell';
import {
  loadOutbox,
  OutboxMessage,
  updateOutbox,
} from '@/lib/chatOutbox';
import { generateKeyBetween } from '@/lib/fractionalIndex';
import { useUIStore } from '@/store/ui';
import { colors, radius, space } from '@/theme/tokens';
import type { ActionCardData, ChatCard, ChatMessage, PersonaName } from '@/types/db';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const PERSONA_OPTIONS: {
  id: PersonaName;
  label: string;
  desc: string;
  icon: IoniconName;
}[] = [
  { id: 'assistant', label: 'Assistant', desc: 'Concise, execution-first', icon: 'flash-outline' },
  { id: 'mentor', label: 'Mentor', desc: 'Structured thinking & coaching', icon: 'compass-outline' },
  { id: 'critic', label: 'Critic', desc: 'Issue, impact, sharp fix', icon: 'analytics-outline' },
  { id: 'motivator', label: 'Motivator', desc: 'Momentum & clear next action', icon: 'flame-outline' },
];

const PERSONA_LABEL_MAP: Record<PersonaName, string> = {
  assistant: 'Assistant',
  mentor: 'Mentor',
  critic: 'Critic',
  motivator: 'Motivator',
};

const STATUS_META = {
  online: { color: colors.success, label: 'Online' },
  warming: { color: colors.warning, label: 'Waking' },
  degraded: { color: colors.warning, label: 'Fallback' },
  offline: { color: colors.danger, label: 'Offline' },
} as const;

type DisplayRow =
  | {
      kind: 'db';
      key: string;
      msg: ChatMessage;
    }
  | {
      kind: 'outbox';
      key: string;
      outbox: OutboxMessage;
    }
  | {
      kind: 'streaming';
      key: string;
      content: string;
      persona: PersonaName;
      model: string;
      tier: string;
      cards: ChatCard[];
    };

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    return await Clipboard.setStringAsync(text);
  } catch {
    // ignore clipboard failures on restricted web contexts
  }
  return false;
}

export default function ChatScreen() {
  const params = useLocalSearchParams<{ pinnedProjectId?: string; prefill?: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const backendStatus = useUIStore((s) => s.backendStatus);
  const setBackendStatus = useUIStore((s) => s.setBackendStatus);
  const showToast = useUIStore((s) => s.showToast);

  const {
    data: pagesData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
  } = useChatMessages();
  const { data: convState } = useConversationState();
  const { data: gmailStatus } = useGmailStatus();
  const { data: projects = [] } = useProjects();
  useChatRealtime();

  const [activePersona, setActivePersona] = useState<PersonaName>('assistant');
  const [personaModalVisible, setPersonaModalVisible] = useState(false);
  const [inputText, setInputText] = useState('');
  const { width, height } = useWindowDimensions();
  const [voiceSettings, setVoiceSettings] = useState(false);
  const voice = useVoice(inputText, setInputText);
  const { readReply } = voice;
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [owner, setOwner] = useState('');
  const [replyId, setReplyId] = useState('');
  const [pinnedProjectId, setPinnedProjectId] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingCards, setStreamingCards] = useState<ChatCard[]>([]);
  const [streamingMeta, setStreamingMeta] = useState<{
    persona: PersonaName;
    model: string;
    tier: string;
  } | null>(null);
  const [selectedMsgMeta, setSelectedMsgMeta] = useState<ChatMessage | null>(null);
  const [saveProjModalMsg, setSaveProjModalMsg] = useState<ChatMessage | null>(null);

  useEffect(() => {
    if (typeof params.pinnedProjectId === 'string' && params.pinnedProjectId) {
      setPinnedProjectId(params.pinnedProjectId);
    }
    if (typeof params.prefill === 'string' && params.prefill) {
      setInputText(params.prefill);
    }
  }, [params.pinnedProjectId, params.prefill]);

  const abortCtrlRef = useRef<AbortController | null>(null);
  const sendingOutboxRef = useRef(false);

  useEffect(() => {
    if (convState?.active_persona) {
      setActivePersona(convState.active_persona);
    }
  }, [convState?.active_persona]);

  useEffect(() => {
    let live = true;
    void supabase.auth.getSession().then(async ({ data }) => {
      const id = data.session?.user.id;
      if (!id) return;
      const saved = await loadOutbox(id);
      if (live) { setOwner(id); setOutbox(saved); }
    }).catch(() => showToast({ message: 'Could not load unsent messages.' }));
    return () => { live = false; abortCtrlRef.current?.abort(); };
  }, [showToast]);

  const invalidateDashboardCaches = useCallback(() => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      queryClient.invalidateQueries({ queryKey: ['events'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
      queryClient.invalidateQueries({ queryKey: ['memory_facts'] }),
      queryClient.invalidateQueries({ queryKey: ['profile'] }),
    ]);
  }, [queryClient]);

  const dispatchOutboxItem = useCallback(
    async (item: OutboxMessage) => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token || data.session?.user.id !== owner) {
        setOutbox(await updateOutbox(owner, item.client_msg_id, { ...item, status: 'failed' }));
        return;
      }

      let reply = '';
      setReplyId('');
      setOutbox(prev => prev.map(m => m.client_msg_id === item.client_msg_id ? { ...m, status: 'sending' } : m));
      const controller = new AbortController();
      abortCtrlRef.current = controller;
      setIsStreaming(true);
      setStreamingText('');
      setStreamingCards([]);
      setStreamingMeta({ persona: item.persona, model: '...', tier: 'fast' });

      try {
        await streamChatMessage(
          token,
          {
            client_msg_id: item.client_msg_id,
            content: item.content,
            persona: item.persona,
            pinned_project_id: item.pinned_project_id,
          },
          {
            onMeta: (meta) => {
              setReplyId(meta.message_id);
              setStreamingMeta({
                persona: meta.persona,
                model: meta.model,
                tier: meta.tier,
              });
              setBackendStatus(meta.degraded ? 'degraded' : 'online');
            },
            onToken: (delta) => {
              reply += delta;
              setStreamingText((prev) => prev + delta);
            },
            onAction: (action) => {
              setStreamingCards((prev) => [...prev, action]);
              invalidateDashboardCaches();
              if (action.status === 'applied') {
                showToast({
                  message: action.summary,
                  undoLabel: 'Undo',
                  onUndo: () => {
                    void undoAction(token, action.action_id).then(() => {
                      void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
                      invalidateDashboardCaches();
                    });
                  },
                });
              }
            },
            onCard: (card) => {
              setStreamingCards((prev) => [...prev, card]);
            },
            onDone: (done) => {
              if (!controller.signal.aborted && reply) readReply(done.message_id, reply);
              setBackendStatus(done.degraded ? 'degraded' : 'online');
              invalidateDashboardCaches();
            },
            onError: (err) => {
              showToast({ message: err.message || 'Assistant error' });
            },
          },
          controller.signal,
        );

        await queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
        setOutbox(await updateOutbox(owner, item.client_msg_id));
        void queryClient.invalidateQueries({ queryKey: CONVERSATION_STATE_KEY });
      } catch (err) {
        if (controller.signal.aborted) {
          setOutbox(await updateOutbox(owner, item.client_msg_id));
          void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
        } else {
          setOutbox(await updateOutbox(owner, item.client_msg_id, { ...item, status: 'failed' }));
          showToast({ message: err instanceof Error ? err.message : 'Could not reach Tabs.' });
        }
      } finally {
        abortCtrlRef.current = null;
        setIsStreaming(false);
        setStreamingText('');
        setStreamingCards([]);
        setStreamingMeta(null);
      }
    },
    [invalidateDashboardCaches, owner, readReply, queryClient, setBackendStatus, showToast],
  );

  useEffect(() => {
    if (backendStatus !== 'online' && backendStatus !== 'degraded') return;
    if (isStreaming || sendingOutboxRef.current) return;
    const queued = outbox.find((m) => m.status === 'queued');
    if (!queued) return;

    sendingOutboxRef.current = true;
    void dispatchOutboxItem(queued).finally(() => {
      sendingOutboxRef.current = false;
    });
  }, [backendStatus, outbox, isStreaming, dispatchOutboxItem]);

  useEffect(() => {
    if ((backendStatus !== 'warming' && backendStatus !== 'offline') || !isBackendConfigured) return;
    if (backendStatus === 'offline' && !outbox.some(m => m.status === 'queued')) return;
    const timer = setInterval(() => {
      void pingHealth(4800).then(() => setBackendStatus('online')).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [backendStatus, outbox, setBackendStatus]);

  const adding = useRef(false);
  async function handleSend(overrideText?: string) {
    const trimmed = (overrideText ?? inputText).trim();
    if (!trimmed || isStreaming || adding.current || voice.mode !== 'idle') return;
    if (!owner || !isBackendConfigured) {
      showToast({ message: owner ? 'Connect the backend to send messages.' : 'Waiting for your session.' });
      return;
    }
    adding.current = true;
    voice.silence();
    setShowShortcuts(false);
    const item: OutboxMessage = {
      client_msg_id: makeUuid(),
      content: trimmed,
      persona: activePersona,
      pinned_project_id: pinnedProjectId,
      created_at: new Date().toISOString(),
      status: 'queued',
    };
    try {
      setOutbox(await updateOutbox(owner, item.client_msg_id, item));
      if (!overrideText) setInputText(current => current === inputText ? '' : current);
      if (backendStatus === 'warming' || backendStatus === 'offline') {
        showToast({ message: 'Queued. Tabs will send this when connected.' });
      }
    } catch {
      showToast({ message: 'Could not save this message. Please try again.' });
    } finally {
      adding.current = false;
    }
  }

  async function handleStop() {
    abortCtrlRef.current?.abort();
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) {
      void stopChatGeneration(token);
    }
  }

  async function handleSelectPersona(nextPersona: PersonaName) {
    setPersonaModalVisible(false);
    if (nextPersona === activePersona) return;
    const previousPersona = activePersona;
    setActivePersona(nextPersona);

    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    try {
      if (!token || !isBackendConfigured) throw new Error('Connect to switch personas.');
      await updatePersona(token, nextPersona);
      void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
      void queryClient.invalidateQueries({ queryKey: CONVERSATION_STATE_KEY });
    } catch (err) {
      setActivePersona(previousPersona);
      showToast({
        message: err instanceof Error ? err.message : 'Failed to switch persona',
      });
    }
  }

  const dbMessages = useMemo(() => {
    const all = pagesData?.pages.flat() ?? [];
    const seen = new Set<string>();
    const deduped: ChatMessage[] = [];
    for (const m of all) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        deduped.push(m);
      }
    }
    return deduped;
  }, [pagesData]);

  const dbClientMsgIds = useMemo(
    () => new Set(dbMessages.map((m) => m.client_msg_id).filter(Boolean)),
    [dbMessages],
  );

  const listRows: DisplayRow[] = useMemo(() => {
    const rows: DisplayRow[] = [];
    if (isStreaming && streamingMeta) {
      rows.push({
        kind: 'streaming',
        key: 'streaming-active',
        content: streamingText || 'Thinking...',
        persona: streamingMeta.persona,
        model: streamingMeta.model,
        tier: streamingMeta.tier,
        cards: streamingCards,
      });
    }

    const pendingOutbox = [...outbox]
      .filter((o) => o.status === 'failed' || !dbClientMsgIds.has(o.client_msg_id))
      .reverse();
    for (const o of pendingOutbox) {
      rows.push({ kind: 'outbox', key: `outbox-${o.client_msg_id}`, outbox: o });
    }

    for (const msg of dbMessages) {
      if (isStreaming && (msg.id === replyId || msg.status === 'streaming')) continue;
      if (msg.client_msg_id && outbox.some(o => o.status === 'failed' && o.client_msg_id === msg.client_msg_id)) continue;
      rows.push({ kind: 'db', key: msg.id, msg });
    }
    return rows;
  }, [
    isStreaming,
    streamingMeta,
    streamingText,
    replyId,
    streamingCards,
    outbox,
    dbClientMsgIds,
    dbMessages,
  ]);

  const status = STATUS_META[backendStatus];
  const currentPersonaOpt =
    PERSONA_OPTIONS.find((p) => p.id === activePersona) ?? PERSONA_OPTIONS[0];

  return (
    <ScreenShell edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <View style={styles.brand}>
          <Wordmark size={26} />
          <View style={[styles.statusDot, { backgroundColor: status.color }]} accessibilityLabel={status.label} />
        </View>
        <View style={styles.controls}>
          {voice.available && (
            <Pressable accessibilityRole="button" accessibilityLabel="Hey Tabs voice settings"
              style={styles.tool} onPress={() => setVoiceSettings(true)} disabled={voice.mode !== 'idle'}>
              <Ionicons name={voice.wake === 'off' ? 'radio-outline' : 'radio'} size={21}
                color={voice.wake === 'off' ? colors.textSecondary : colors.accent} />
            </Pressable>
          )}
          <Pressable accessibilityRole="switch" accessibilityState={{ checked: voice.autoRead }}
            accessibilityLabel="Read new replies aloud" style={styles.tool} onPress={voice.toggleRead}>
            <Ionicons name={voice.autoRead ? 'volume-high' : 'volume-mute-outline'} size={21}
              color={voice.autoRead ? colors.accent : colors.textSecondary} />
          </Pressable>
          <Pressable style={styles.personaTrigger} onPress={() => setPersonaModalVisible(true)}
            accessibilityRole="button" accessibilityLabel="Change persona">
            <Ionicons name={currentPersonaOpt.icon} size={15} color={colors.accent} />
            <Text style={styles.personaTriggerText}>{currentPersonaOpt.label}</Text>
            <Ionicons name="chevron-down" size={14} color={colors.textMuted} />
          </Pressable>
        </View>
      </View>

      {(voice.connecting || voice.wake === 'loading' || voice.wake === 'thinking' || voice.wake === 'speaking') && (
        <Pressable style={styles.noticeBar} onPress={() => setVoiceSettings(true)}>
          <Ionicons name="radio" size={16} color={colors.accent} />
          <Text style={styles.noticeText} accessibilityLiveRegion="polite">
            {voice.wake === 'thinking' ? 'Hey Tabs · Thinking…' : voice.wake === 'speaking'
              ? 'Hey Tabs · Speaking…' : 'Starting Hey Tabs · Keep the app open'}
          </Text>
        </Pressable>
      )}

      {backendStatus === 'offline' || backendStatus === 'degraded' ? (
        <Pressable style={styles.noticeBar} onPress={() => setBackendStatus('warming')}>
          <Text style={styles.noticeText}>{backendStatus === 'offline' ? 'Offline' : 'Using a fallback model'} · Tap to reconnect</Text>
        </Pressable>
      ) : null}
      {backendStatus === 'warming' ? (
        <View style={styles.noticeBar}>
          <ActivityIndicator size="small" color={colors.warning} />
          <Text style={styles.noticeText}>
            Waking Tabs. You can still use your planner.
          </Text>
        </View>
      ) : null}

      {gmailStatus?.status === 'needs_reauth' ? (
        <Pressable style={styles.alertBar} onPress={() => router.push('/mail')}>
          <Ionicons name="alert-circle-outline" size={15} color={colors.danger} />
          <Text style={styles.alertText}>
            Gmail reconnect needed — tap for Mail Digest details
          </Text>
        </Pressable>
      ) : null}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 60 : 0}
      >
        <FlatList
          style={voice.mode !== 'idle' && styles.hidden}
          inverted={listRows.length > 0}
          keyboardShouldPersistTaps="handled"
          data={listRows}
          keyExtractor={(item) => item.key}
          contentContainerStyle={[styles.listContent, !listRows.length && styles.emptyBox]}
          onEndReached={() => {
            if (hasNextPage && !isFetchingNextPage) {
              void fetchNextPage();
            }
          }}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            isFetchingNextPage || isLoading ? (
              <ActivityIndicator style={styles.loader} color={colors.accent} />
            ) : undefined
          }
          ListEmptyComponent={!isLoading && voice.mode === 'idle'
            ? <Welcome send={handleSend} listen={voice.start} /> : undefined}
          renderItem={({ item }) => {
            if (item.kind === 'streaming') {
              return (
                <View style={styles.assistantTurn}>
                  <View style={styles.assistantHeader}>
                    <Text style={styles.roleTag}>
                      tabs{item.persona !== 'assistant' ? ' · ' + PERSONA_LABEL_MAP[item.persona] : ''}
                    </Text>
                  </View>
                  <SafeMarkdown content={item.content} />
                  {item.cards.map((card, idx) =>
                    card.type === 'action' ? (
                      <ActionCard key={card.action_id} card={card} />
                    ) : (
                      <SourcesCard key={`${card.type}-${idx}`} card={card} />
                    ),
                  )}
                </View>
              );
            }

            if (item.kind === 'outbox') {
              const o = item.outbox;
              return (
                <View style={styles.userBubble}>
                  <Text style={styles.userText}>{o.content}</Text>
                  <View style={styles.outboxMeta}>
                    <Text style={styles.outboxStatus}>
                      {o.status === 'failed'
                        ? 'Failed'
                        : o.status === 'queued'
                          ? 'Queued'
                          : 'Sending...'}
                    </Text>
                    {o.status === 'failed' ? (
                      <Pressable disabled={isStreaming || sendingOutboxRef.current} onPress={() => {
                        if (sendingOutboxRef.current) return;
                        sendingOutboxRef.current = true;
                        void dispatchOutboxItem(o).finally(() => { sendingOutboxRef.current = false; });
                      }} hitSlop={8}>
                        <Text style={styles.retryText}>Retry</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            }

            const m = item.msg;
            if (m.role === 'system_event') {
              return (
                <View style={styles.dividerRow}>
                  <View style={styles.dividerLine} />
                  <Text style={styles.dividerText}>{m.content}</Text>
                  <View style={styles.dividerLine} />
                </View>
              );
            }

            if (m.role === 'user') {
              return (
                <Pressable
                  style={styles.userBubble}
                  onLongPress={() => setSelectedMsgMeta(m)}
                >
                  <Text style={styles.userText}>{m.content}</Text>
                </Pressable>
              );
            }

            return (
              <Pressable
                style={styles.assistantTurn}
                onLongPress={() => setSelectedMsgMeta(m)}
              >
                <View style={styles.assistantHeader}>
                  <Text style={styles.roleTag}>
                    tabs{m.persona && m.persona !== 'assistant' ? ' · ' + PERSONA_LABEL_MAP[m.persona] : ''}
                  </Text>
                  {m.status === 'complete' && !!m.content && (
                    <Pressable accessibilityRole="button" hitSlop={9}
                      accessibilityLabel={voice.speaking === m.id ? 'Stop reading' : 'Read aloud'}
                      onPress={() => voice.speaking === m.id ? voice.silence() : voice.speak(m.id, m.content)}>
                      <Ionicons name={voice.speaking === m.id ? 'stop-circle' : 'volume-medium-outline'}
                        size={17} color={voice.speaking === m.id ? colors.accent : colors.textMuted} />
                    </Pressable>
                  )}
                </View>
                <SafeMarkdown content={m.content} />
                {Array.isArray(m.cards)
                  ? m.cards.map((card, idx) => {
                      if (!card || typeof card !== 'object') return null;
                      if (card.type === 'action') {
                        return (
                          <ActionCard
                            key={(card as ActionCardData).action_id}
                            card={card as ActionCardData}
                          />
                        );
                      }
                      if (
                        card.type === 'sources' ||
                        card.type === 'news' ||
                        card.type === 'briefing'
                      ) {
                        return <SourcesCard key={`${card.type}-${idx}`} card={card} />;
                      }
                      return null;
                    })
                  : null}
              </Pressable>
            );
          }}
        />

        {pinnedProjectId ? (
          <View style={styles.pinnedRow}>
            <View style={styles.pinnedLeft}>
              <Ionicons name="link-outline" size={14} color={colors.accent} />
              <Text style={styles.pinnedText} numberOfLines={1}>
                Context:{' '}
                {projects.find((p) => p.id === pinnedProjectId)?.title ??
                  pinnedProjectId.slice(0, 8)}
              </Text>
            </View>
            <Pressable onPress={() => setPinnedProjectId(null)} hitSlop={8}>
              <Ionicons name="close" size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : null}

        {(voice.wake === 'ready' || voice.wake === 'command') && voice.mode === 'idle' && (
          <View style={styles.wakeDraft}>
            <Text style={styles.personaOptTitle} accessibilityLiveRegion="polite">
              {voice.wake === 'ready' ? 'Voice draft ready' : 'Hey Tabs · Listening…'}
            </Text>
            <Text style={styles.metaItem}>
              {voice.wake === 'ready' ? 'Transcribe with Groq or discard. Expires in 5 minutes.'
                : voice.automatic ? 'Pause to send automatically and hear the answer.'
                : 'Pause when you’ve finished speaking.'}
            </Text>
            <View style={styles.controls}>
              <Pressable style={styles.cancel} onPress={() => void voice.finish(true, true)}>
                <Text style={styles.personaTriggerText}>Discard</Text>
              </Pressable>
              {voice.wake === 'ready' && (
                <Pressable style={styles.finish} onPress={() => void voice.finish(false, true)}>
                  <Text style={styles.primaryModalBtnText}>Transcribe</Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
        {voice.mode !== 'idle' ? (
          <ScrollView contentContainerStyle={styles.voicePanel}>
            <Signal size={Math.min(width * 0.92, height * 0.46, 440)} listening={voice.mode === 'listening'} />
            <Text style={styles.voiceTitle} accessibilityLiveRegion="polite">
              {voice.mode === 'listening' ? 'Listening · 0:' + String(voice.seconds).padStart(2, '0')
                : voice.mode === 'starting' ? 'Starting microphone…' : 'Transcribing…'}
            </Text>
            {voice.available && voice.mode === 'listening' && (
              <View style={styles.meter} accessibilityLabel="Microphone input level">
                <View style={[styles.meterFill, { width: `${voice.level * 100}%` }]} />
              </View>
            )}
            <Text style={styles.voiceHint}>Groq transcribes your audio. Review before sending.</Text>
            <View style={styles.controls}>
              <Pressable style={styles.cancel} onPress={() => void voice.finish(true)} accessibilityRole="button">
                <Text style={styles.personaTriggerText}>Cancel</Text>
              </Pressable>
              {voice.mode === 'listening' && (
                <Pressable style={styles.finish} onPress={() => void voice.finish()} accessibilityRole="button">
                  <Ionicons name="stop" size={15} color={colors.ctaText} />
                  <Text style={styles.primaryModalBtnText}>Finish</Text>
                </Pressable>
              )}
            </View>
          </ScrollView>
        ) : (
          <View style={styles.composerOuter}>
            {showShortcuts && !isStreaming && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled" contentContainerStyle={styles.shortcuts}>
                {prompts.map(p => (
                  <Pressable key={p.label} style={styles.personaTrigger} onPress={() => void handleSend(p.text)}>
                    <Ionicons name={p.icon} size={16} color={p.tint} />
                    <Text style={styles.personaTriggerText}>{p.label}</Text>
                  </Pressable>
                ))}
                <Pressable style={styles.personaTrigger} onPress={() => void handleSend('/help')}>
                  <Text style={styles.personaTriggerText}>All commands</Text>
                </Pressable>
              </ScrollView>
            )}
            <View style={styles.composerPill}>
              <Pressable style={styles.tool} accessibilityLabel="Shortcuts" accessibilityRole="button"
                disabled={isStreaming} onPress={() => setShowShortcuts(!showShortcuts)}>
                <Ionicons name={showShortcuts ? 'close' : 'add'} size={25} color={colors.textSecondary} />
              </Pressable>
              <TextInput
                style={styles.input} value={inputText} onChangeText={setInputText}
                accessibilityLabel="Message tabs" placeholder="Ask tabs anything"
                placeholderTextColor={colors.textMuted} multiline maxLength={4000}
                numberOfLines={Platform.OS === 'web' ? Math.min(4, inputText.split('\n').length) : undefined}
              />
              {isStreaming ? (
                <Pressable style={styles.stopBtn} onPress={() => void handleStop()} accessibilityLabel="Stop generation">
                  <Ionicons name="stop" size={16} color={colors.danger} />
                </Pressable>
              ) : (
                <>
                  <Pressable accessibilityLabel="Start voice input" accessibilityRole="button" onPress={voice.start}
                    style={inputText.trim() ? styles.tool : styles.sendBtn}>
                    <Ionicons name="mic" size={21} color={inputText.trim() ? colors.accent : colors.ctaText} />
                  </Pressable>
                  {!!inputText.trim() && (
                    <Pressable style={styles.sendBtn} onPress={() => void handleSend()}
                      accessibilityLabel="Send message" accessibilityRole="button">
                      <Ionicons name="arrow-up" size={22} color={colors.ctaText} />
                    </Pressable>
                  )}
                </>
              )}
            </View>
          </View>
        )}
      </KeyboardAvoidingView>

      <Modal visible={voiceSettings} transparent animationType="fade" onRequestClose={() => setVoiceSettings(false)}>
        <Pressable style={styles.backdrop} onPress={() => setVoiceSettings(false)}>
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <View style={styles.controls}>
              <Ionicons name="radio" size={22} color={colors.accent} />
              <Text style={[styles.modalTitle, styles.flex]}>Hey Tabs</Text>
              <Pressable onPress={() => setVoiceSettings(false)} hitSlop={12} accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: height * 0.68 }} contentContainerStyle={{ gap: 14 }}>
              <View style={styles.personaOpt}>
                <Pressable accessibilityLabel="Preview voice"
                  onPress={() => voice.speaking === 'preview' ? voice.silence() : voice.preview()}>
                  <Ionicons name={voice.speaking === 'preview' ? 'stop-circle' : 'play-circle'} color={colors.accent} size={34} />
                </Pressable>
                <View style={styles.flex}>
                  <Text style={styles.personaOptTitle}>{voice.voiceName}</Text>
                  <Text style={styles.personaOptDesc}>Android voice · Preview</Text>
                </View>
                {voice.voiceCount > 1 && ([-1, 1] as const).map(step => (
                  <Pressable key={step} accessibilityLabel={step === 1 ? 'Next voice' : 'Previous voice'}
                    onPress={() => voice.cycleVoice(step)} hitSlop={8}>
                    <Ionicons name={step === 1 ? 'chevron-forward' : 'chevron-back'} color={colors.accent} size={21} />
                  </Pressable>
                ))}
              </View>
              <Text style={styles.voiceDescription}>
                Say “Hey Tabs”, wait for the beep and ask a question. Pause to finish. The mic stays active while locked and uses extra battery.
              </Text>
              <Text style={styles.personaOptTitle}>Hands-free answers</Text>
              <Text style={styles.voiceDescription}>
                Anyone nearby can trigger Tabs. After the beep, up to 15 seconds of audio go to Groq automatically. Answers play aloud, even while locked. This mode has no access to private history or actions.
              </Text>
              <Text style={styles.personaOptDesc}>
                Runs for up to 24 hours. Stop from the notification at any time.
              </Text>
              {voice.wake === 'off' && !voice.connecting ? (
                <>
                  <Pressable style={styles.primaryModalBtn} onPress={() => {
                    voice.silence();
                    setVoiceSettings(false);
                    void voice.toggleWake(true);
                  }}>
                    <Text style={styles.primaryModalBtnText}>Enable hands-free answers</Text>
                  </Pressable>
                  <Pressable style={styles.secondaryModalBtn} onPress={() => {
                    voice.silence();
                    setVoiceSettings(false);
                    void voice.toggleWake(false);
                  }}>
                    <Text style={styles.secondaryModalBtnText}>Use draft review instead</Text>
                  </Pressable>
                </>
              ) : (
                <Pressable style={styles.primaryModalBtn} onPress={() => {
                  voice.silence();
                  setVoiceSettings(false);
                  void voice.toggleWake();
                }}>
                  <Text style={styles.primaryModalBtnText}>
                    {voice.connecting ? 'Cancel setup' : voice.automatic ? 'Stop hands-free answers' : 'Stop Hey Tabs'}
                  </Text>
                </Pressable>
              )}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Persona Picker Modal */}
      <Modal
        visible={personaModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPersonaModalVisible(false)}
      >
        <Pressable
          style={styles.backdrop}
          onPress={() => setPersonaModalVisible(false)}
        >
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Choose a persona</Text>
            {PERSONA_OPTIONS.map((opt) => {
              const selected = activePersona === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  style={[styles.personaOpt, selected && styles.personaOptActive]}
                  onPress={() => void handleSelectPersona(opt.id)}
                >
                  <Ionicons
                    name={opt.icon}
                    size={18}
                    color={selected ? colors.accent : colors.textSecondary}
                  />
                  <View style={styles.flex}>
                    <Text style={styles.personaOptTitle}>{opt.label}</Text>
                    <Text style={styles.personaOptDesc}>{opt.desc}</Text>
                  </View>
                  {selected ? (
                    <Ionicons name="checkmark-circle" size={18} color={colors.accent} />
                  ) : null}
                </Pressable>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Message Metadata Modal */}
      <Modal
        visible={selectedMsgMeta !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedMsgMeta(null)}
      >
        <Pressable
          style={styles.backdrop}
          onPress={() => setSelectedMsgMeta(null)}
        >
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Message Details</Text>
            {selectedMsgMeta ? (
              <View style={styles.metaList}>
                <Text style={styles.metaItem}>Role: {selectedMsgMeta.role}</Text>
                <Text style={styles.metaItem}>
                  Persona: {selectedMsgMeta.persona ?? '—'}
                </Text>
                <Text style={styles.metaItem}>
                  Tier / Model: {selectedMsgMeta.tier ?? '—'} / {selectedMsgMeta.model ?? '—'}
                </Text>
                <Text style={styles.metaItem}>
                  Tokens (in/out/cached): {selectedMsgMeta.tokens_in ?? '—'} /{' '}
                  {selectedMsgMeta.tokens_out ?? '—'} /{' '}
                  {selectedMsgMeta.cached_tokens ?? '—'}
                </Text>
                <Pressable
                  style={styles.primaryModalBtn}
                  onPress={async () => {
                    const ok = await copyTextSafe(selectedMsgMeta.content);
                    setSelectedMsgMeta(null);
                    showToast({
                      message: ok ? 'Copied to clipboard' : 'Copy unavailable on this platform',
                    });
                  }}
                >
                  <Text style={styles.primaryModalBtnText}>Copy Message</Text>
                </Pressable>
                <Pressable
                  style={styles.secondaryModalBtn}
                  onPress={() => {
                    const target = selectedMsgMeta;
                    setSelectedMsgMeta(null);
                    setSaveProjModalMsg(target);
                  }}
                >
                  <Text style={styles.secondaryModalBtnText}>Save to Project</Text>
                </Pressable>
              </View>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Save Message to Project Modal */}
      <Modal
        visible={saveProjModalMsg !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSaveProjModalMsg(null)}
      >
        <Pressable
          style={styles.backdrop}
          onPress={() => setSaveProjModalMsg(null)}
        >
          <Pressable style={styles.modalCard} onPress={() => {}}>
            <Text style={styles.modalTitle}>Save to Project</Text>
            {projects
              .filter((p) => !p.archived)
              .map((proj) => (
                <Pressable
                  key={proj.id}
                  style={styles.personaOpt}
                  onPress={async () => {
                    const msg = saveProjModalMsg;
                    setSaveProjModalMsg(null);
                    if (!msg) return;
                    const { data: userData } = await supabase.auth.getUser();
                    const uid = userData.user?.id;
                    if (!uid) return;
                    const { data: existingBlocks } = await supabase
                      .from('project_blocks')
                      .select('position')
                      .eq('project_id', proj.id)
                      .order('position', { ascending: false })
                      .limit(1);
                    const lastPos =
                      existingBlocks && existingBlocks[0]
                        ? String(existingBlocks[0].position)
                        : null;
                    const nextPos = generateKeyBetween(lastPos, null);
                    const { error } = await supabase.from('project_blocks').insert({
                      project_id: proj.id,
                      user_id: uid,
                      position: nextPos,
                      type: 'callout',
                      content: { text: msg.content },
                    });
                    if (error) { showToast({ message: 'Could not save this note.' }); return; }
                    void queryClient.invalidateQueries({
                      queryKey: projectBlocksQueryKey(proj.id),
                    });
                    showToast({ message: `Saved to ${proj.title}` });
                  }}
                >
                  <Ionicons name="folder-outline" size={16} color={colors.accent} />
                  <Text style={styles.personaOptTitle}>{proj.title}</Text>
                </Pressable>
              ))}
          </Pressable>
        </Pressable>
      </Modal>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  header: {
    width: '100%', maxWidth: 820, alignSelf: 'center',
    minHeight: 62,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.bg,
  },
  personaTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  pressedSurface: {
    backgroundColor: colors.surfacePressed,
  },
  personaTriggerText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tool: { width: 40, height: 42, alignItems: 'center', justifyContent: 'center' },
  shortcuts: { gap: 8, paddingBottom: 12 },
  hidden: { display: 'none' },
  wakeDraft: { padding: 16, gap: 10, backgroundColor: colors.surface, alignItems: 'center' },
  meter: { marginTop: 14, width: 148, height: 5, borderRadius: 4, overflow: 'hidden', backgroundColor: colors.surfaceElevated },
  meterFill: { height: 5, borderRadius: 4, backgroundColor: colors.accent },
  voiceDescription: { color: colors.textSecondary, fontSize: 14, lineHeight: 21 },
  voicePanel: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 20, backgroundColor: colors.bg },
  voiceTitle: { marginTop: 10, color: colors.text, fontFamily: 'SpaceGrotesk', fontSize: 22, letterSpacing: -0.6 },
  voiceHint: { fontSize: 13, color: colors.textSecondary, textAlign: 'center', marginTop: 12, marginBottom: 28 },
  cancel: { paddingHorizontal: 25, paddingVertical: 16, borderRadius: 24, backgroundColor: colors.surfaceElevated },
  finish: { flexDirection: 'row', gap: 6, paddingHorizontal: 25, paddingVertical: 16, alignItems: 'center', borderRadius: 24, backgroundColor: colors.ctaBg },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  noticeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.warningSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.accentBorder,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  noticeText: {
    flex: 1,
    color: colors.text,
    fontSize: 12,
  },
  alertBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.dangerBorder,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
  },
  alertText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  listContent: {
    maxWidth: 820, width: '100%', alignSelf: 'center',
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.lg,
    gap: 14,
  },
  loader: {
    paddingVertical: space.md,
  },
  emptyBox: { flexGrow: 1, justifyContent: 'center' },
  userBubble: {
    alignSelf: 'flex-end',
    maxWidth: '84%',
    backgroundColor: '#1D304C',
    borderWidth: 1,
    borderColor: colors.accentBorder,
    borderRadius: 18,
    borderBottomRightRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  userText: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 21,
  },
  outboxMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    justifyContent: 'flex-end',
  },
  outboxStatus: {
    color: colors.textMuted,
    fontSize: 11,
  },
  retryText: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  assistantTurn: {
    alignSelf: 'stretch',
    paddingVertical: 4,
    gap: 6,
  },
  assistantHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  roleTag: { color: colors.accent, fontSize: 16, fontFamily: 'SpaceGrotesk', letterSpacing: -0.35 },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginVertical: 4,
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
  },
  dividerText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  pinnedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.accentSoft,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.accentBorder,
    paddingHorizontal: space.lg,
    paddingVertical: 7,
  },
  pinnedLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pinnedText: {
    flex: 1,
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  composerOuter: {
    maxWidth: 820, alignSelf: 'center', width: '100%', padding: 12,
  },
  composerPill: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: 28,
    paddingLeft: 6,
    paddingRight: 6,
    paddingVertical: 6,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 42,
    color: colors.text,
    fontSize: 16,
    paddingVertical: 10,
    outlineWidth: 0,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    backgroundColor: colors.ctaBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%', maxWidth: 440, alignSelf: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: 18,
    gap: 10,
  },
  modalTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.25,
    marginBottom: 4,
  },
  personaOpt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.bgSubtle,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
  },
  personaOptActive: {
    borderColor: colors.accentBorder,
    backgroundColor: colors.accentSoft,
  },
  personaOptTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  personaOptDesc: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 1,
  },
  metaList: {
    gap: 8,
  },
  metaItem: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  primaryModalBtn: {
    marginTop: 8,
    backgroundColor: colors.ctaBg,
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryModalBtnText: {
    color: colors.ctaText,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryModalBtn: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryModalBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
