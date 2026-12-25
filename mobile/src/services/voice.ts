/**
 * Messages vocaux : enregistrement et lecture.
 *
 * Le lecteur du téléphone ne sait lire qu'un fichier : la voix est déchiffrée
 * dans le cache de l'app le temps de l'écoute, puis effacée.
 */
import { useEffect, useState } from 'react';
import {
  AudioQuality, createAudioPlayer, IOSOutputFormat, requestRecordingPermissionsAsync,
  setAudioModeAsync, type AudioPlayer, type RecordingOptions,
} from 'expo-audio';
import type { MediaRef } from './content';
import { readMedia } from './media';
import { forgetFile, writeClear } from './mediaFiles';

/** Une voix, pas de la musique : 240 ko par minute. */
export const VOICE_OPTIONS: RecordingOptions = {
  isMeteringEnabled: true,
  extension: '.m4a',
  sampleRate: 24000,
  numberOfChannels: 1,
  bitRate: 32000,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.HIGH },
  web: {},
};
export const VOICE_MAX_SECONDS = 5 * 60;

export async function askMicrophone(): Promise<boolean> {
  return (await requestRecordingPermissionsAsync()).granted;
}

/** Avant d'enregistrer : la lecture s'arrête, le son des autres apps aussi. */
export async function startRecordingMode(): Promise<void> {
  voicePlayer.stop();
  await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix' });
}

/** Après : sans cela, iOS lirait les vocaux dans l'écouteur, très bas. */
export async function endRecordingMode(): Promise<void> {
  await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
}

export interface PlayerState {
  id: string | null;       // fichier en cours, lu ou en pause
  playing: boolean;
  loading: boolean;
  position: number;        // secondes
}

const IDLE: PlayerState = { id: null, playing: false, loading: false, position: 0 };

/** Un seul vocal à la fois : en lancer un autre arrête le premier. */
function createVoicePlayer() {
  let state = IDLE;
  let player: AudioPlayer | null = null;
  let clearCopy: string | null = null;
  let turn = 0;                              // écarte une ouverture dépassée
  const listeners = new Set<(s: PlayerState) => void>();

  const set = (change: Partial<PlayerState>) => {
    state = { ...state, ...change };
    for (const l of [...listeners]) l(state);
  };

  function stop(): void {
    turn++;
    player?.remove();
    player = null;
    if (clearCopy) forgetFile(clearCopy);
    clearCopy = null;
    if (state !== IDLE) { state = IDLE; set({}); }
  }

  async function play(convId: string, ref: MediaRef): Promise<void> {
    stop();
    const mine = turn;
    set({ id: ref.id, loading: true });
    try {
      const bytes = await readMedia(convId, ref);
      if (mine !== turn) return;
      const uri = await writeClear(`${ref.id}.m4a`, bytes);
      if (mine !== turn) { forgetFile(uri); return; }
      clearCopy = uri;
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true, interruptionMode: 'doNotMix' });
      if (mine !== turn) return;
      player = createAudioPlayer({ uri }, { updateInterval: 100 });
      player.addListener('playbackStatusUpdate', s => {
        if (mine !== turn) return;
        if (s.didJustFinish) { stop(); return; }
        set({ playing: s.playing, loading: false, position: s.currentTime });
      });
      player.play();
    } catch (err) {
      if (mine === turn) stop();
      throw err;
    }
  }

  return {
    stop,
    async toggle(convId: string, ref: MediaRef): Promise<void> {
      if (state.id !== ref.id) return play(convId, ref);
      if (!player) return;                   // s'ouvre encore
      if (state.playing) player.pause(); else player.play();
    },
    current: () => state,
    subscribe(listener: (s: PlayerState) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const voicePlayer = createVoicePlayer();

/** État de lecture d'un vocal donné : les autres bulles ne se redessinent pas. */
export function useVoice(id: string): PlayerState {
  const mine = (s: PlayerState) => (s.id === id ? s : IDLE);
  const [state, setState] = useState(() => mine(voicePlayer.current()));
  useEffect(() => voicePlayer.subscribe(s => setState(mine(s))), [id]);
  return state;
}
