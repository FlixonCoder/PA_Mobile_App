import { colors } from '@/theme/tokens';
import { useEffect, useRef, useState } from 'react';
import {
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  UpsertBlockInput,
  useBatchUpsertBlocks,
  useDeleteBlock,
} from '@/api/queries/projects';
import { BlockTypeMenu } from '@/components/BlockEditor/BlockTypeMenu';
import { generateKeyBetween } from '@/lib/fractionalIndex';
import type { BlockContent, BlockType, ProjectBlock } from '@/types/db';

interface DraftBlock {
  id: string;
  position: string;
  type: BlockType;
  content: BlockContent;
}

interface BlockEditorProps {
  projectId: string;
  initialBlocks: ProjectBlock[];
  onSaveStatusChange?: (status: 'idle' | 'saving' | 'saved') => void;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback RFC4122 v4 generator
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function BlockEditor({
  projectId,
  initialBlocks,
  onSaveStatusChange,
}: BlockEditorProps) {
  const batchUpsert = useBatchUpsertBlocks(projectId);
  const deleteBlock = useDeleteBlock(projectId);

  const [blocks, setBlocks] = useState<DraftBlock[]>([]);
  const [hydratedProject, setHydratedProject] = useState<string | null>(null);
  const [menuTargetId, setMenuTargetId] = useState<string | null>(null);
  const [menuMode, setMenuMode] = useState<'insert' | 'convert'>('insert');
  const [menuVisible, setMenuVisible] = useState(false);

  const dirtyIdsRef = useRef<Set<string>>(new Set());
  const blocksRef = useRef<DraftBlock[]>([]);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  blocksRef.current = blocks;

  useEffect(() => {
    if (hydratedProject === projectId) return;
    const sorted = [...initialBlocks].sort((a, b) =>
      a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
    );
    setBlocks(
      sorted.map((b) => ({
        id: b.id,
        position: b.position,
        type: b.type,
        content: b.content ?? {},
      })),
    );
    dirtyIdsRef.current.clear();
    setHydratedProject(projectId);
  }, [initialBlocks, projectId, hydratedProject]);

  async function flushDirty() {
    const ids = Array.from(dirtyIdsRef.current);
    if (ids.length === 0) return;
    dirtyIdsRef.current.clear();

    const payload: UpsertBlockInput[] = [];
    for (const id of ids) {
      const found = blocksRef.current.find((b) => b.id === id);
      if (found) {
        payload.push({
          id: found.id,
          project_id: projectId,
          position: found.position,
          type: found.type,
          content: found.content,
        });
      }
    }
    if (payload.length === 0) return;

    onSaveStatusChange?.('saving');
    try {
      await batchUpsert.mutateAsync(payload);
      onSaveStatusChange?.('saved');
    } catch {
      for (const item of payload) {
        dirtyIdsRef.current.add(item.id);
      }
      onSaveStatusChange?.('idle');
    }
  }

  function scheduleAutosave(changedId: string) {
    dirtyIdsRef.current.add(changedId);
    onSaveStatusChange?.('saving');
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = setTimeout(() => {
      void flushDirty();
    }, 1000);
  }

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      void flushDirty();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateBlockContent(id: string, patch: Partial<BlockContent>) {
    setBlocks((prev) =>
      prev.map((b) => (b.id === id ? { ...b, content: { ...b.content, ...patch } } : b)),
    );
    scheduleAutosave(id);
  }

  function handleTextChange(block: DraftBlock, text: string) {
    // Typing '/' in an empty block opens the slash block-type menu (PROJ-04)
    if (text === '/' && !(block.content.text ?? '').length) {
      setMenuMode('convert');
      setMenuTargetId(block.id);
      setMenuVisible(true);
      return;
    }
    updateBlockContent(block.id, { text });
  }

  function insertBlock(type: BlockType, afterId: string | null) {
    const current = blocksRef.current;
    let beforePos: string | null = null;
    let afterPos: string | null = null;
    let insertIdx = current.length;

    if (afterId !== null) {
      const idx = current.findIndex((b) => b.id === afterId);
      if (idx !== -1) {
        beforePos = current[idx].position;
        afterPos = idx + 1 < current.length ? current[idx + 1].position : null;
        insertIdx = idx + 1;
      }
    } else if (current.length > 0) {
      beforePos = current[current.length - 1].position;
    }

    const pos = generateKeyBetween(beforePos, afterPos);
    const created: DraftBlock = {
      id: makeUuid(),
      position: pos,
      type,
      content: type === 'todo' ? { text: '', checked: false } : { text: '' },
    };

    setBlocks((prev) => [
      ...prev.slice(0, insertIdx),
      created,
      ...prev.slice(insertIdx),
    ]);
    scheduleAutosave(created.id);
  }

  function convertBlockType(blockId: string, nextType: BlockType) {
    setBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== blockId) return b;
        const nextContent: BlockContent =
          nextType === 'divider'
            ? {}
            : nextType === 'todo'
              ? { text: b.content.text ?? '', checked: b.content.checked ?? false }
              : { ...b.content, text: b.content.text ?? '' };
        return { ...b, type: nextType, content: nextContent };
      }),
    );
    scheduleAutosave(blockId);
  }

  function moveBlock(index: number, delta: -1 | 1) {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= blocks.length) return;

    const list = [...blocks];
    const [moving] = list.splice(index, 1);
    list.splice(targetIdx, 0, moving);

    const beforePos = targetIdx > 0 ? list[targetIdx - 1].position : null;
    const afterPos = targetIdx + 1 < list.length ? list[targetIdx + 1].position : null;
    const nextPos = generateKeyBetween(beforePos, afterPos);

    list[targetIdx] = { ...moving, position: nextPos };
    setBlocks(list);
    scheduleAutosave(moving.id);
  }

  function removeBlock(blockId: string) {
    dirtyIdsRef.current.delete(blockId);
    setBlocks((prev) => prev.filter((b) => b.id !== blockId));
    void deleteBlock.mutateAsync(blockId);
  }

  let numberedCounter = 0;

  return (
    <View style={styles.container}>
      {blocks.length === 0 ? (
        <Text style={styles.emptyHint}>
          Empty page. Tap "+ Add Block" below or type "/" inside any block.
        </Text>
      ) : null}

      {blocks.map((block, index) => {
        if (block.type === 'numbered') {
          numberedCounter += 1;
        } else {
          numberedCounter = 0;
        }

        return (
          <View key={block.id} style={styles.blockCard}>
            <View style={styles.blockToolbar}>
              <Pressable
                style={styles.typeBadge}
                onPress={() => {
                  setMenuMode('convert');
                  setMenuTargetId(block.id);
                  setMenuVisible(true);
                }}
              >
                <Text style={styles.typeBadgeText}>{block.type.toUpperCase()}</Text>
              </Pressable>

              <View style={styles.toolbarActions}>
                <Pressable
                  style={styles.toolBtn}
                  onPress={() => moveBlock(index, -1)}
                  disabled={index === 0}
                >
                  <Text style={styles.toolBtnText}>↑</Text>
                </Pressable>
                <Pressable
                  style={styles.toolBtn}
                  onPress={() => moveBlock(index, 1)}
                  disabled={index === blocks.length - 1}
                >
                  <Text style={styles.toolBtnText}>↓</Text>
                </Pressable>
                <Pressable
                  style={styles.toolBtn}
                  onPress={() => {
                    setMenuMode('insert');
                    setMenuTargetId(block.id);
                    setMenuVisible(true);
                  }}
                >
                  <Text style={styles.toolBtnText}>+</Text>
                </Pressable>
                <Pressable style={styles.toolBtn} onPress={() => removeBlock(block.id)}>
                  <Text style={styles.deleteBtnText}>✕</Text>
                </Pressable>
              </View>
            </View>

            {block.type === 'divider' ? (
              <View style={styles.dividerLine} />
            ) : block.type === 'todo' ? (
              <View style={styles.rowInput}>
                <Pressable
                  style={[
                    styles.todoBox,
                    block.content.checked && styles.todoBoxChecked,
                  ]}
                  onPress={() =>
                    updateBlockContent(block.id, { checked: !block.content.checked })
                  }
                >
                  <Text style={styles.todoMark}>{block.content.checked ? '✓' : ''}</Text>
                </Pressable>
                <TextInput
                  style={[
                    styles.input,
                    block.content.checked && styles.todoDoneText,
                  ]}
                  value={block.content.text ?? ''}
                  onChangeText={(txt) => handleTextChange(block, txt)}
                  multiline
                  placeholder='To-do item (or "/" for block types)'
                  placeholderTextColor="#6B7280"
                />
              </View>
            ) : block.type === 'link' ? (
              <View style={styles.linkGroup}>
                <TextInput
                  style={styles.input}
                  value={block.content.text ?? ''}
                  onChangeText={(txt) => handleTextChange(block, txt)}
                  placeholder="Link title"
                  placeholderTextColor="#6B7280"
                />
                <View style={styles.linkUrlRow}>
                  <TextInput
                    style={[styles.input, styles.linkUrlInput]}
                    value={block.content.url ?? ''}
                    onChangeText={(url) => updateBlockContent(block.id, { url })}
                    autoCapitalize="none"
                    placeholder="https://..."
                    placeholderTextColor="#6B7280"
                  />
                  {block.content.url ? (
                    <Pressable
                      style={styles.openLinkBtn}
                      onPress={() => {
                        const url = block.content.url ?? '';
                        if (/^https?:\/\//i.test(url)) {
                          void Linking.openURL(url);
                        }
                      }}
                    >
                      <Text style={styles.openLinkText}>Open</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : block.type === 'code' ? (
              <View style={styles.codeBox}>
                <TextInput
                  style={styles.codeLangInput}
                  value={block.content.language ?? ''}
                  onChangeText={(language) => updateBlockContent(block.id, { language })}
                  autoCapitalize="none"
                  placeholder="language (e.g. ts, sql)"
                  placeholderTextColor="#6B7280"
                />
                <TextInput
                  style={[styles.input, styles.codeInput]}
                  value={block.content.text ?? ''}
                  onChangeText={(txt) => handleTextChange(block, txt)}
                  multiline
                  placeholder="Code snippet..."
                  placeholderTextColor="#6B7280"
                />
              </View>
            ) : (
              <View
                style={[
                  styles.rowInput,
                  block.type === 'quote' && styles.quoteWrap,
                  block.type === 'callout' && styles.calloutWrap,
                ]}
              >
                {block.type === 'bullet' ? (
                  <Text style={styles.prefixGlyph}>•</Text>
                ) : null}
                {block.type === 'numbered' ? (
                  <Text style={styles.prefixGlyph}>{numberedCounter}.</Text>
                ) : null}
                {block.type === 'callout' ? (
                  <Text style={styles.prefixGlyph}>💡</Text>
                ) : null}
                <TextInput
                  style={[
                    styles.input,
                    block.type === 'h1' && styles.h1Input,
                    block.type === 'h2' && styles.h2Input,
                    block.type === 'h3' && styles.h3Input,
                    block.type === 'quote' && styles.quoteInput,
                  ]}
                  value={block.content.text ?? ''}
                  onChangeText={(txt) => handleTextChange(block, txt)}
                  multiline
                  placeholder='Type text or "/" for commands'
                  placeholderTextColor="#6B7280"
                />
              </View>
            )}
          </View>
        );
      })}

      <Pressable
        style={styles.addBtn}
        onPress={() => {
          setMenuMode('insert');
          setMenuTargetId(blocks.length > 0 ? blocks[blocks.length - 1].id : null);
          setMenuVisible(true);
        }}
      >
        <Text style={styles.addBtnText}>+ Add Block</Text>
      </Pressable>

      <BlockTypeMenu
        visible={menuVisible}
        title={menuMode === 'convert' ? 'Convert Block Type' : 'Insert Block'}
        onClose={() => setMenuVisible(false)}
        onSelect={(selectedType) => {
          setMenuVisible(false);
          if (menuMode === 'convert' && menuTargetId) {
            convertBlockType(menuTargetId, selectedType);
          } else {
            insertBlock(selectedType, menuTargetId);
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
  },
  emptyHint: {
    color: colors.textMuted,
    fontSize: 13,
    paddingVertical: 12,
  },
  blockCard: {
    backgroundColor: '#16161A',
    borderColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  blockToolbar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  typeBadge: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  typeBadgeText: {
    color: colors.accent,
    fontSize: 10,
    fontWeight: '700',
  },
  toolbarActions: {
    flexDirection: 'row',
    gap: 6,
  },
  toolBtn: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: colors.bgSubtle,
  },
  toolBtnText: {
    color: '#A1A1AA',
    fontSize: 13,
    fontWeight: '700',
  },
  deleteBtnText: {
    color: '#F87171',
    fontSize: 12,
    fontWeight: '700',
  },
  rowInput: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  prefixGlyph: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '700',
    paddingTop: 4,
  },
  input: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  h1Input: {
    fontSize: 22,
    fontWeight: '800',
  },
  h2Input: {
    fontSize: 18,
    fontWeight: '700',
  },
  h3Input: {
    fontSize: 16,
    fontWeight: '700',
  },
  quoteWrap: {
    borderLeftWidth: 2,
    borderLeftColor: colors.accent,
    paddingLeft: 10,
  },
  quoteInput: {
    fontStyle: 'italic',
    color: '#A1A1AA',
  },
  calloutWrap: {
    backgroundColor: colors.accentSoft,
    borderRadius: 8,
    padding: 8,
  },
  dividerLine: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    marginVertical: 8,
  },
  todoBox: {
    width: 20,
    height: 20,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  todoBoxChecked: {
    backgroundColor: '#34D399',
    borderColor: '#34D399',
  },
  todoMark: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '800',
  },
  todoDoneText: {
    color: colors.textMuted,
    textDecorationLine: 'line-through',
  },
  codeBox: {
    backgroundColor: colors.bgSubtle,
    borderRadius: 8,
    padding: 8,
    gap: 6,
  },
  codeLangInput: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '600',
  },
  codeInput: {
    fontFamily: 'monospace',
    fontSize: 13,
  },
  linkGroup: {
    gap: 6,
  },
  linkUrlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  linkUrlInput: {
    color: colors.accent,
    fontSize: 13,
  },
  openLinkBtn: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  openLinkText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  addBtn: {
    backgroundColor: '#16161A',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  addBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
});
