import {
  RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder,
} from 'expo-audio';
import { useFocusEffect } from 'expo-router';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Keyboard } from 'react-native';

import { isBackendConfigured } from '@/api/backend';
import { discardRecording, transcribeRecording } from '@/api/voice';
import { appendTranscript, speechChunks } from '@/lib/voice';
import { useUIStore } from '@/store/ui';

type Mode = 'idle' | 'starting' | 'listening' | 'transcribing';

export function useVoice(draft: string, setDraft: (text: string) => void) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [mode, setMode] = useState<Mode>('idle');
  const [seconds, setSeconds] = useState(0);
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [autoRead, setAutoRead] = useState(false);
  const showToast = useUIStore(s => s.showToast);
  const active = useRef(false);
  const recording = useRef(false);
  const clip = useRef<AbortController | null>(null);
  const speechId = useRef(0);
  const auto = useRef(false);

  const silence = useCallback(() => {
    speechId.current++;
    setSpeaking(null);
    void Speech.stop().catch(() => {});
  }, []);

  const speak = useCallback((id: string, content: string) => {
    if (!active.current || clip.current || useUIStore.getState().isLocked) return;
    silence();
    const current = speechId.current;
    const chunks = speechChunks(content, Math.min(500, Speech.maxSpeechInputLength || 500));
    const error = () => {
      if (speechId.current !== current) return;
      setSpeaking(null);
      showToast({ message: 'Read aloud is unavailable on this device.' });
    };
    const next = () => {
      if (speechId.current !== current) return;
      const text = chunks.shift();
      if (!text) { setSpeaking(null); return; }
      setSpeaking(id);
      try {
        Speech.speak(text, { onDone: next, onError: error });
      } catch { error(); }
    };
    next();
  }, [showToast, silence]);

  const toggleRead = () => {
    auto.current = !auto.current;
    setAutoRead(auto.current);
    if (!auto.current) silence();
    showToast({ message: auto.current ? 'Tabs will read new replies aloud.' : 'Spoken replies off.' });
  };
  const readReply = useCallback((id: string, text: string) => {
    if (auto.current) speak(id, text);
  }, [speak]);

  const finish = useCallback(async (cancel = false) => {
    const session = clip.current;
    if (!session) return;
    if (cancel) session.abort();
    if (!recording.current) return;
    recording.current = false;
    setMode('transcribing');
    const timeout = setTimeout(() => {
      session.abort();
      showToast({ message: 'Transcription timed out. Try again or type your message.' });
    }, 60000);
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri || session.signal.aborted) return;
      const text = await transcribeRecording(uri, session.signal);
      if (!session.signal.aborted && active.current) setDraft(appendTranscript(draft, text));
    } catch (err) {
      if (active.current && !session.signal.aborted) {
        showToast({ message: err instanceof Error ? err.message : 'Recording failed. Try again.' });
      }
    } finally {
      clearTimeout(timeout);
      if (recorder.uri) discardRecording(recorder.uri);
      void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      clip.current = null;
      setMode('idle');
    }
  }, [draft, recorder, setDraft, showToast]);

  const start = async () => {
    if (clip.current) return;
    if (!isBackendConfigured) { showToast({ message: 'Connect the backend to use voice.' }); return; }
    silence();
    Keyboard.dismiss();
    const session = new AbortController();
    clip.current = session;
    setSeconds(0);
    setMode('starting');
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) throw new Error('Allow microphone access in Settings, or type your message.');
      if (session.signal.aborted) return;
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      recording.current = true;
      if (session.signal.aborted || !active.current) { await finish(true); return; }
      setMode('listening');
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Could not start the microphone.' });
    } finally {
      if (!recording.current && clip.current === session) {
        void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
        clip.current = null;
        setMode('idle');
      }
    }
  };

  useEffect(() => {
    if (mode !== 'listening') return;
    const tick = setInterval(() => setSeconds(value => value + 1), 1000);
    const limit = setTimeout(() => void finish(), 45000);
    return () => { clearTimeout(limit); clearInterval(tick); };
  }, [mode, finish]);

  const cancel = useRef(finish);
  cancel.current = finish;
  useFocusEffect(useCallback(() => {
    active.current = true;
    function stop() {
      active.current = false;
      silence();
      void cancel.current(true);
    }
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') stop();
      if (state === 'active') active.current = true;
    });
    return () => { sub.remove(); stop(); };
  }, [silence]));

  return { mode, seconds, start, finish, speak, silence, speaking, autoRead, toggleRead, readReply };
}
