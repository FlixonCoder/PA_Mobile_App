import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { isBackendConfigured } from '@/api/backend';
import { allowAudio, nativeVoice, plainError, type VoiceStatus } from '@/lib/nativeVoice';
import { ensureVoiceSession } from '@/lib/phoneSync';
import { useUIStore } from '@/store/ui';

const IDLE: VoiceStatus = {
  wake: 'off', error: '', level: 0, manual: false, auto: false, heard: '', answer: '',
};

/** The live spoken conversation, shared by Chat, Notes, and Health. */
export function useConversation() {
  const [status, setStatus] = useState(IDLE);
  const [connecting, setConnecting] = useState(false);
  const showToast = useUIStore(s => s.showToast);
  const client = useQueryClient();
  const before = useRef(IDLE.wake);
  const { wake } = status;
  const talking = !['off', 'loading', 'armed'].includes(wake);

  useEffect(() => {
    if (!nativeVoice) return;
    const poll = () => {
      if (AppState.currentState !== 'active') return;
      const next = nativeVoice!.status();
      setStatus(prev => {
        const same = (Object.keys(next) as (keyof VoiceStatus)[]).every(k => prev[k] === next[k]);
        return same ? prev : next;
      });
      if (next.error) showToast({ message: next.error });
    };
    poll();
    const timer = setInterval(poll, talking ? 120 : 500);
    return () => clearInterval(timer);
  }, [showToast, talking]);

  useEffect(() => {
    // Whatever Jarvis just did shows up on every screen.
    if (before.current === 'thinking' || before.current === 'saving') {
      for (const key of ['tasks', 'events', 'notes', 'health', 'focus', 'chat', 'projects']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
    }
    before.current = wake;
  }, [client, wake]);

  const begin = useCallback(async (mode: 'listen' | 'talk' | 'note') => {
    if (!nativeVoice || useUIStore.getState().isLocked) return;
    if (!isBackendConfigured) { showToast({ message: 'Connect the backend to use voice.' }); return; }
    setConnecting(true);
    try {
      await allowAudio(true);
      await ensureVoiceSession();
      if (mode === 'listen') await nativeVoice.listen();
      else await nativeVoice.talk(mode);
    } catch (e) {
      showToast({ message: plainError(e, 'Could not start Jarvis.') });
    } finally { setConnecting(false); }
  }, [showToast]);

  const listen = useCallback(() => begin('listen'), [begin]);
  const off = useCallback(() => nativeVoice?.disable(), []);

  return {
    ...status, talking, connecting, available: !!nativeVoice,
    meter: Math.min(1, Math.sqrt(status.level / 2500)),
    listen, talk: () => begin('talk'), note: () => begin('note'),
    finish: () => nativeVoice?.finishTurn(), cancel: () => nativeVoice?.cancelTurn(),
    off,
  };
}

export type Conversation = ReturnType<typeof useConversation>;
