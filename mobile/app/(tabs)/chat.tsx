import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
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
import { generateKeyBetween } from '@/lib/fractionalIndex';
import {
  enqueueOutboxMessage,
  loadOutbox,
  OutboxMessage,
  removeOutboxMessage,
} from '@/lib/chatOutbox';
import { useUIStore } from '@/store/ui';
import type { ActionCardData, ChatCard, ChatMessage, PersonaName } from '@/types/db';

const PERSONA_OPTIONS: { id: PersonaName; label: string; desc: string }[] = [
  { id: 'assistant', label: 'Personal Assistant', desc: 'Concise, action-first' },
  { id: 'mentor', label: 'Mentor', desc: 'Socratic, teaching-focused' },
  { id: 'critic', label: 'Critic', desc: 'Issue -> Why it matters -> Fix' },
  { id: 'motivator', label: 'Motivator', desc: 'Warm, goal-anchored action' },
];

const PERSONA_LABEL_MAP: Record<PersonaName, string> = {
  assistant: 'Personal Assistant',
  mentor: 'Mentor',
  critic: 'Critic',
  motivator: 'Motivator',
};

const STATUS_META = {
  online: { color: '#34D399', label: 'Online' },
  warming: { color: '#FBBF24', label: 'Waking assistant' },
  degraded: { color: '#FB923C', label: 'Degraded' },
  offline: { color: '#F87171', label: 'Offline' },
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
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // ignore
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
    void loadOutbox().then(setOutbox);
  }, []);

  const dispatchOutboxItem = useCallback(
    async (item: OutboxMessage) => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setOutbox((prev) =>
          prev.map((m) =>
            m.client_msg_id === item.client_msg_id ? { ...m, status: 'failed' } : m,
          ),
        );
        return;
      }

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
            pinned_project_id: pinnedProjectId,
          },
          {
            onMeta: (meta) => {
              setStreamingMeta({
                persona: meta.persona,
                model: meta.model,
                tier: meta.tier,
              });
              setBackendStatus(meta.degraded ? 'degraded' : 'online');
            },
            onToken: (delta) => {
              setStreamingText((prev) => prev + delta);
            },
            onAction: (action) => {
              setStreamingCards((prev) => [...prev, action]);
              if (action.status === 'applied') {
                showToast({
                  message: action.summary,
                  undoLabel: 'Undo',
                  onUndo: () => {
                    void undoAction(token, action.action_id).then(() => {
                      void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
                    });
                  },
                });
              }
            },
            onCard: (card) => {
              setStreamingCards((prev) => [...prev, card]);
            },
            onDone: (done) => {
              setBackendStatus(done.degraded ? 'degraded' : 'online');
            },
            onError: (err) => {
              showToast({ message: err.message || 'Assistant error' });
            },
          },
          controller.signal,
        );

        const remaining = await removeOutboxMessage(item.client_msg_id);
        setOutbox(remaining);
        void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
        void queryClient.invalidateQueries({ queryKey: CONVERSATION_STATE_KEY });
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        if (!isAbort) {
          setOutbox((prev) =>
            prev.map((m) =>
              m.client_msg_id === item.client_msg_id ? { ...m, status: 'failed' } : m,
            ),
          );
          if (err instanceof Error) {
            showToast({ message: err.message });
          }
        } else {
          const remaining = await removeOutboxMessage(item.client_msg_id);
          setOutbox(remaining);
          void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
        }
      } finally {
        abortCtrlRef.current = null;
        setIsStreaming(false);
        setStreamingText('');
        setStreamingCards([]);
        setStreamingMeta(null);
      }
    },
    [pinnedProjectId, queryClient, setBackendStatus, showToast],
  );

  // Auto-flush queued outbox items when backend wakes (CHAT-04)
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

  // Poll /health while warming so queued messages auto-send once Render wakes
  useEffect(() => {
    if (backendStatus !== 'warming' || !isBackendConfigured) return undefined;
    const timer = setInterval(() => {
      void pingHealth(5000)
        .then(() => setBackendStatus('online'))
        .catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [backendStatus, setBackendStatus]);

  async function handleSend() {
    const trimmed = inputText.trim();
    if (!trimmed || isStreaming) return;

    const item: OutboxMessage = {
      client_msg_id: makeUuid(),
      content: trimmed,
      persona: activePersona,
      created_at: new Date().toISOString(),
      status: backendStatus === 'warming' ? 'queued' : 'sending',
    };

    setInputText('');
    const nextOutbox = await enqueueOutboxMessage(item);
    setOutbox(nextOutbox);

    if (backendStatus === 'warming') {
      showToast({ message: 'Backend waking — message queued and will auto-send.' });
      return;
    }
    await dispatchOutboxItem(item);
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
    setActivePersona(nextPersona);

    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token || !isBackendConfigured) return;

    try {
      await updatePersona(token, nextPersona);
      void queryClient.invalidateQueries({ queryKey: CHAT_MESSAGES_KEY });
      void queryClient.invalidateQueries({ queryKey: CONVERSATION_STATE_KEY });
    } catch (err) {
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

  // Inverted FlatList: index 0 is bottom (newest)
  const listRows: DisplayRow[] = useMemo(() => {
    const rows: DisplayRow[] = [];
    if (isStreaming && streamingMeta) {
      rows.push({
        kind: 'streaming',
        key: 'streaming-active',
        content: streamingText || '...',
        persona: streamingMeta.persona,
        model: streamingMeta.model,
        tier: streamingMeta.tier,
        cards: streamingCards,
      });
    }

    const pendingOutbox = [...outbox]
      .filter((o) => !dbClientMsgIds.has(o.client_msg_id))
      .reverse();
    for (const o of pendingOutbox) {
      rows.push({ kind: 'outbox', key: `outbox-${o.client_msg_id}`, outbox: o });
    }

    for (const msg of dbMessages) {
      rows.push({ kind: 'db', key: msg.id, msg });
    }
    return rows;
  }, [isStreaming, streamingMeta, streamingText, outbox, dbClientMsgIds, dbMessages]);

  const status = STATUS_META[backendStatus];

  return (
    <SafeAreaView style={styles.container}>
      {/* Header: Persona chip + Backend status dot */}
      <View style={styles.header}>
        <Pressable
          style={styles.personaChip}
          onPress={() => setPersonaModalVisible(true)}
        >
          <Text style={styles.personaText}>{PERSONA_LABEL_MAP[activePersona]} ▾</Text>
        </Pressable>

        <View style={styles.statusPill}>
          <View style={[styles.dot, { backgroundColor: status.color }]} />
          <Text style={styles.statusText}>{status.label}</Text>
        </View>
      </View>

      {backendStatus === 'warming' ? (
        <View style={styles.wakeBanner}>
          <ActivityIndicator size="small" color="#FBBF24" />
          <Text style={styles.wakeText}>
            Waking your assistant (about 1 min). Tasks, Calendar & Projects work offline/directly.
          </Text>
        </View>
      ) : null}

      {gmailStatus?.status === 'needs_reauth' ? (
        <Pressable style={styles.reauthBanner} onPress={() => router.push('/mail')}>
          <Text style={styles.reauthText}>
            Reconnect Gmail: token expired or revoked. Tap for Mail Digest details.
          </Text>
        </Pressable>
      ) : null}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={60}
      >
        <FlatList
          inverted
          data={listRows}
          keyExtractor={(item) => item.key}
          contentContainerStyle={styles.listContent}
          onEndReached={() => {
            if (hasNextPage && !isFetchingNextPage) {
              void fetchNextPage();
            }
          }}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            isFetchingNextPage || isLoading ? (
              <ActivityIndicator style={styles.loader} color="#60A5FA" />
            ) : undefined
          }
          ListEmptyComponent={
            !isLoading ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>Pilot Assistant</Text>
                <Text style={styles.emptyCopy}>
                  One persistent thread across all personas. Ask anything, or try
                  `/persona critic`, `@mentor`, or `/usage`.
                </Text>
              </View>
            ) : undefined
          }
          renderItem={({ item }) => {
            if (item.kind === 'streaming') {
              return (
                <View style={styles.assistantBubble}>
                  <Text style={styles.roleTag}>
                    {PERSONA_LABEL_MAP[item.persona]} · {item.tier}
                  </Text>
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
                          ? 'Queued (waking...)'
                          : 'Sending...'}
                    </Text>
                    {o.status === 'failed' ? (
                      <Pressable onPress={() => void dispatchOutboxItem(o)}>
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
                style={styles.assistantBubble}
                onLongPress={() => setSelectedMsgMeta(m)}
              >
                {m.persona ? (
                  <Text style={styles.roleTag}>
                    {PERSONA_LABEL_MAP[m.persona]}
                    {m.status === 'streaming' ? ' · streaming' : ''}
                  </Text>
                ) : null}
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

        {/* Pinned project chip (PROJ-09) */}
        {pinnedProjectId ? (
          <View style={styles.pinnedRow}>
            <Text style={styles.pinnedText}>
              Pinned project:{' '}
              {projects.find((p) => p.id === pinnedProjectId)?.title ?? pinnedProjectId.slice(0, 8)}
            </Text>
            <Pressable onPress={() => setPinnedProjectId(null)}>
              <Text style={styles.pinnedClear}>✕</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Composer */}
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={inputText}
            onChangeText={setInputText}
            placeholder={`Message ${PERSONA_LABEL_MAP[activePersona]}...`}
            placeholderTextColor="#6B7280"
            multiline
            maxLength={4000}
            editable={!isStreaming}
          />
          {isStreaming ? (
            <Pressable style={styles.stopBtn} onPress={() => void handleStop()}>
              <Text style={styles.stopText}>Stop</Text>
            </Pressable>
          ) : (
            <Pressable
              style={[styles.sendBtn, !inputText.trim() && styles.sendBtnDisabled]}
              onPress={() => void handleSend()}
              disabled={!inputText.trim()}
            >
              <Text style={styles.sendText}>Send</Text>
            </Pressable>
          )}
        </View>
      </KeyboardAvoidingView>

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
            <Text style={styles.modalTitle}>Switch Persona</Text>
            {PERSONA_OPTIONS.map((opt) => (
              <Pressable
                key={opt.id}
                style={[
                  styles.personaOpt,
                  activePersona === opt.id && styles.personaOptActive,
                ]}
                onPress={() => void handleSelectPersona(opt.id)}
              >
                <Text style={styles.personaOptTitle}>{opt.label}</Text>
                <Text style={styles.personaOptDesc}>{opt.desc}</Text>
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Message Metadata + Copy Modal (CHAT-11, CHAT-12) */}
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
                  Tier / Model: {selectedMsgMeta.tier ?? '—'} /{' '}
                  {selectedMsgMeta.model ?? '—'}
                </Text>
                <Text style={styles.metaItem}>
                  Tokens (in/out/cached): {selectedMsgMeta.tokens_in ?? '—'} /{' '}
                  {selectedMsgMeta.tokens_out ?? '—'} /{' '}
                  {selectedMsgMeta.cached_tokens ?? '—'}
                </Text>
                <Pressable
                  style={styles.copyBtn}
                  onPress={async () => {
                    const ok = await copyTextSafe(selectedMsgMeta.content);
                    setSelectedMsgMeta(null);
                    showToast({
                      message: ok ? 'Copied message to clipboard' : 'Copy unavailable on this platform',
                    });
                  }}
                >
                  <Text style={styles.copyBtnText}>Copy Message</Text>
                </Pressable>
                <Pressable
                  style={styles.saveProjBtn}
                  onPress={() => {
                    const target = selectedMsgMeta;
                    setSelectedMsgMeta(null);
                    setSaveProjModalMsg(target);
                  }}
                >
                  <Text style={styles.saveProjBtnText}>Save to Project</Text>
                </Pressable>
              </View>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Save Message to Project Modal (PROJ-07) */}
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
                    await supabase.from('project_blocks').insert({
                      project_id: proj.id,
                      user_id: uid,
                      position: nextPos,
                      type: 'callout',
                      content: { text: msg.content },
                    });
                    void queryClient.invalidateQueries({
                      queryKey: projectBlocksQueryKey(proj.id),
                    });
                    showToast({ message: `Saved to ${proj.title}` });
                  }}
                >
                  <Text style={styles.personaOptTitle}>
                    {proj.icon ? `${proj.icon} ` : ''}
                    {proj.title}
                  </Text>
                </Pressable>
              ))}
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0D12',
  },
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  personaChip: {
    backgroundColor: '#172033',
    borderColor: '#2B3B5E',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  personaText: {
    color: '#93C5FD',
    fontSize: 13,
    fontWeight: '600',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusText: {
    color: '#9CA3AF',
    fontSize: 12,
    fontWeight: '500',
  },
  wakeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#29200C',
    borderBottomWidth: 1,
    borderBottomColor: '#78350F',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  wakeText: {
    flex: 1,
    color: '#FDE68A',
    fontSize: 12,
  },
  reauthBanner: {
    backgroundColor: '#3B181A',
    borderBottomWidth: 1,
    borderBottomColor: '#991B1B',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  reauthText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 10,
  },
  loader: {
    paddingVertical: 12,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
  },
  emptyTitle: {
    color: '#F3F4F6',
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 8,
  },
  emptyCopy: {
    color: '#9CA3AF',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  userBubble: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    backgroundColor: '#1E3A8A',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  userText: {
    color: '#F9FAFB',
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
    color: '#93C5FD',
    fontSize: 11,
  },
  retryText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '700',
  },
  assistantBubble: {
    alignSelf: 'flex-start',
    maxWidth: '94%',
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 6,
  },
  roleTag: {
    color: '#60A5FA',
    fontSize: 11,
    fontWeight: '700',
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginVertical: 6,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#1F2636',
  },
  dividerText: {
    color: '#6B7280',
    fontSize: 11,
    fontWeight: '600',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#1F2636',
    backgroundColor: '#0F131C',
  },
  input: {
    flex: 1,
    maxHeight: 120,
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 12,
    color: '#F9FAFB',
    fontSize: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sendBtn: {
    backgroundColor: '#60A5FA',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
  sendText: {
    color: '#0B0D12',
    fontSize: 14,
    fontWeight: '700',
  },
  stopBtn: {
    backgroundColor: '#7F1D1D',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  stopText: {
    color: '#FCA5A5',
    fontSize: 14,
    fontWeight: '700',
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#131722',
    borderColor: '#1F2636',
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 10,
  },
  modalTitle: {
    color: '#F3F4F6',
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 4,
  },
  personaOpt: {
    backgroundColor: '#0B0D12',
    borderColor: '#252E42',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 2,
  },
  personaOptActive: {
    borderColor: '#60A5FA',
    backgroundColor: '#172554',
  },
  personaOptTitle: {
    color: '#F3F4F6',
    fontSize: 14,
    fontWeight: '700',
  },
  personaOptDesc: {
    color: '#9CA3AF',
    fontSize: 12,
  },
  metaList: {
    gap: 8,
  },
  metaItem: {
    color: '#D1D5DB',
    fontSize: 13,
  },
  copyBtn: {
    marginTop: 8,
    backgroundColor: '#60A5FA',
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  copyBtnText: {
    color: '#0B0D12',
    fontSize: 14,
    fontWeight: '700',
  },
  saveProjBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 11,
    alignItems: 'center',
  },
  saveProjBtnText: {
    color: '#93C5FD',
    fontSize: 14,
    fontWeight: '600',
  },
  pinnedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#172033',
    borderTopWidth: 1,
    borderTopColor: '#2B3B5E',
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  pinnedText: {
    color: '#93C5FD',
    fontSize: 12,
    fontWeight: '600',
  },
  pinnedClear: {
    color: '#9CA3AF',
    fontSize: 13,
    paddingHorizontal: 6,
  },
});
