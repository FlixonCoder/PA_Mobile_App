import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { BlockType } from '@/types/db';

export const BLOCK_TYPE_OPTIONS: { type: BlockType; label: string; hint: string }[] = [
  { type: 'text', label: 'Text', hint: 'Plain paragraph' },
  { type: 'h1', label: 'Heading 1', hint: 'Large section title' },
  { type: 'h2', label: 'Heading 2', hint: 'Medium heading' },
  { type: 'h3', label: 'Heading 3', hint: 'Small heading' },
  { type: 'bullet', label: 'Bulleted List', hint: '• Bullet point' },
  { type: 'numbered', label: 'Numbered List', hint: '1. Ordered item' },
  { type: 'todo', label: 'To-do', hint: 'Checkbox item' },
  { type: 'quote', label: 'Quote', hint: 'Indented quotation' },
  { type: 'callout', label: 'Callout', hint: 'Highlighted note' },
  { type: 'divider', label: 'Divider', hint: 'Horizontal rule' },
  { type: 'code', label: 'Code', hint: 'Monospace snippet' },
  { type: 'link', label: 'Link', hint: 'URL + label' },
];

interface BlockTypeMenuProps {
  visible: boolean;
  title?: string;
  onSelect: (type: BlockType) => void;
  onClose: () => void;
}

export function BlockTypeMenu({
  visible,
  title = 'Choose Block Type',
  onSelect,
  onClose,
}: BlockTypeMenuProps) {
  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => {}}>
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Pressable onPress={onClose}>
              <Text style={styles.close}>Close</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.list}>
            {BLOCK_TYPE_OPTIONS.map((opt) => (
              <Pressable
                key={opt.type}
                style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
                onPress={() => onSelect(opt.type)}
              >
                <Text style={styles.itemLabel}>{opt.label}</Text>
                <Text style={styles.itemHint}>{opt.hint}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    maxHeight: '75%',
    backgroundColor: '#131722',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#1F2636',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1F2636',
  },
  title: {
    color: '#F3F4F6',
    fontSize: 16,
    fontWeight: '700',
  },
  close: {
    color: '#93C5FD',
    fontSize: 14,
    fontWeight: '600',
  },
  list: {
    padding: 8,
  },
  item: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 10,
  },
  itemPressed: {
    backgroundColor: '#1E293B',
  },
  itemLabel: {
    color: '#F3F4F6',
    fontSize: 14,
    fontWeight: '600',
  },
  itemHint: {
    color: '#6B7280',
    fontSize: 12,
  },
});
