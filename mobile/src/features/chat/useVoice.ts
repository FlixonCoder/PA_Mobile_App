import {
  RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder,
} from 'expo-audio';
import { useNavigation } from 'expo-router';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Keyboard } from 'react-native';

import { isBackendConfigured } from '@/api/backend';
import { discardRecording, transcribeRecording } from '@/api/voice';
import { allowAudio, nativeVoice, type WakeState } from '@/lib/nativeVoice';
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
  const navigation = useNavigation();
  const active = useRef(true);
  const [wake, setWake] = useState<WakeState>('off');
  const [level, setLevel] = useState(0);
  const enabling = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;
  const recording = useRef(false);
  const clip = useRef<AbortController | null>(null);
  const speechId = useRef(0);
  const auto = useRef(false);

  const silence = useCallback(() => {
    speechId.current++;
    setSpeaking(null);
    nativeVoice?.stopSpeech();
    nativeVoice?.muteWake(false);
    void Speech.stop().catch(() => {});
  }, []);

  const speak = useCallback((id: string, content: string) => {
    if (!active.current || clip.current || useUIStore.getState().isLocked) return;
    if (wake === 'command') return;
    silence();
    const current = speechId.current;
    const chunks = speechChunks(content, nativeVoice ? 140 : Math.min(500, Speech.maxSpeechInputLength || 500));
    const done = () => {
      nativeVoice?.muteWake(false);
      setSpeaking(null);
    };
    const error = () => {
      if (speechId.current !== current) return;
      done();
      showToast({ message: 'Read aloud is unavailable on this device.' });
    };
    const next = async () => {
      if (speechId.current !== current) return;
      const text = chunks.shift();
      if (!text) { done(); return; }
      setSpeaking(id);
      nativeVoice?.muteWake(true);
      const played = nativeVoice && await nativeVoice.speak(text).catch(() => false);
      if (speechId.current !== current) return;
      if (played) { void next(); return; }
      try {
        Speech.speak(text, { onDone: () => { void next(); }, onError: error });
      } catch { error(); }
    };
    void next();
  }, [showToast, silence, wake]);

  const toggleRead = () => {
    auto.current = !auto.current;
    setAutoRead(auto.current);
    if (!auto.current) silence();
    showToast({ message: auto.current ? 'Tabs will read new replies aloud.' : 'Spoken replies off.' });
  };
  const readReply = useCallback((id: string, text: string) => {
    if (auto.current) speak(id, text);
  }, [speak]);

  const finish = useCallback(async (cancel = false, fromWake = false) => {
    if (fromWake) {
      if (!nativeVoice || clip.current || !active.current || useUIStore.getState().isLocked) return;
      silence();
      clip.current = new AbortController();
    }
    const session = clip.current;
    if (!session) return;
    if (cancel) session.abort();
    if (!fromWake && !recording.current) return;
    recording.current = false;
    setMode('transcribing');
    const timeout = setTimeout(() => {
      session.abort();
      showToast({ message: 'Transcription timed out. Try again or type your message.' });
    }, 60000);
    let uri: string | null = null;
    try {
      if (nativeVoice) uri = await nativeVoice.finish(fromWake, cancel);
      else {
        await recorder.stop();
        uri = recorder.uri;
      }
      if (session.signal.aborted) return;
      if (!uri) throw new Error('No recording available. Try tapping the microphone again.');
      const text = await transcribeRecording(uri, session.signal);
      if (!session.signal.aborted && active.current) setDraft(appendTranscript(latest.current, text));
    } catch (err) {
      if (active.current && !session.signal.aborted) {
        showToast({ message: err instanceof Error ? err.message : 'Recording failed. Try again.' });
      }
    } finally {
      clearTimeout(timeout);
      if (uri) discardRecording(uri);
      if (!nativeVoice) void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      clip.current = null;
      setMode('idle');
    }
  }, [recorder, setDraft, showToast, silence]);

  const toggleWake = async () => {
    if (!nativeVoice || enabling.current || clip.current) return;
    if (wake !== 'off') { nativeVoice.disable(); setWake('off'); return; }
    enabling.current = true;
    try {
      await allowAudio(true);
      if (active.current && !useUIStore.getState().isLocked) {
        await nativeVoice.enable();
        setWake('loading');
      }
    } catch (e) {
      showToast({ message: e instanceof Error ? e.message : 'Could not enable Hey Tabs.' });
    } finally { enabling.current = false; }
  };

  const start = async () => {
    if (clip.current || enabling.current || wake === 'command' || wake === 'ready') return;
    if (!isBackendConfigured) { showToast({ message: 'Connect the backend to use voice.' }); return; }
    silence();
    Keyboard.dismiss();
    const session = new AbortController();
    clip.current = session;
    setSeconds(0);
    setMode('starting');
    try {
      if (nativeVoice) {
        await allowAudio(false);
        if (session.signal.aborted || useUIStore.getState().isLocked || !navigation.isFocused()) return;
        active.current = true;
        await nativeVoice.start();
      } else {
        const { granted } = await requestRecordingPermissionsAsync();
        if (!granted) throw new Error('Allow microphone access in Settings, or type your message.');
        if (session.signal.aborted) return;
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        await recorder.prepareToRecordAsync();
        recorder.record();
      }
      recording.current = true;
      if (session.signal.aborted || !active.current) { await finish(true); return; }
      setMode('listening');
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Could not start the microphone.' });
    } finally {
      if (!recording.current && clip.current === session) {
        if (!nativeVoice) void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
        clip.current = null;
        setMode('idle');
      }
    }
  };

  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    if (mode !== 'listening') return;
    const tick = setInterval(() => setSeconds(value => value + 1), 1000);
    const limit = setTimeout(() => void finishRef.current(), 45000);
    return () => { clearTimeout(limit); clearInterval(tick); };
  }, [mode]);

  useEffect(() => {
    active.current = navigation.isFocused();
    const stop = () => {
      active.current = false;
      silence();
      void finishRef.current(true);
    };
    const blur = navigation.addListener('blur', stop);
    const focus = navigation.addListener('focus', () => { active.current = true; });
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') {
        active.current = false;
        silence();
        // Permission prompts pause Android before the mic has even started.
        if (recording.current) void finishRef.current(true);
      }
      if (state === 'active') active.current = navigation.isFocused();
    });
    return () => { blur(); focus(); sub.remove(); };
  }, [navigation, silence]);

  useEffect(() => () => {
    active.current = false;
    silence();
    void finishRef.current(true);
  }, [silence]);

  useEffect(() => {
    const voice = nativeVoice;
    if (!voice) return;
    const poll = () => {
      if (!active.current || AppState.currentState !== 'active') return;
      const status = voice.status();
      setWake(status.wake);
      setLevel(Math.min(1, Math.sqrt(status.level / 2500)));
      if (status.error) {
        if (recording.current && !status.manual) void finishRef.current(true);
        showToast({ message: status.error });
      }
    };
    poll();
    const timer = setInterval(poll, mode === 'listening' || wake === 'command' ? 100 : 450);
    return () => clearInterval(timer);
  }, [mode, wake, showToast]);

  return { wake, toggleWake, level, available: !!nativeVoice, mode, seconds, start, finish, speak, silence, speaking, autoRead, toggleRead, readReply };
}
