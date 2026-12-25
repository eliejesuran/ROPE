/**
 * Barre d'enregistrement, à la place du champ de saisie. L'enregistrement
 * commence à l'ouverture ; il s'arrête si l'app passe en arrière-plan, et reste
 * prêt à partir.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Text, TouchableOpacity, View } from 'react-native';
import { useAudioRecorder } from 'expo-audio';
import { clock } from '../services/content';
import { BARS, levelFromDb, resample } from '../services/levels';
import { forgetFile } from '../services/mediaFiles';
import { makeStyles, TOUCH } from '../services/theme';
import { endRecordingMode, startRecordingMode, VOICE_MAX_SECONDS, VOICE_OPTIONS } from '../services/voice';
import { Waveform } from './Waveform';

const MIN_SECONDS = 1;

interface Props {
  onSend: (recording: { uri: string; seconds: number; levels: number[] }) => void;
  onClose: () => void;
}

type Phase = 'starting' | 'recording' | 'stopped';
const LABEL: Record<Phase, string> = {
  starting: 'Le micro se prépare',
  recording: 'Enregistrement en cours',
  stopped: 'Enregistrement terminé',
};

export function VoiceRecorder({ onSend, onClose }: Props) {
  const styles = useStyles();
  // À la fermeture, Expo libère l'enregistreur avant notre nettoyage : on ne le
  // consulte plus là, on garde son fichier à part.
  const recorder = useAudioRecorder(VOICE_OPTIONS);
  const file = useRef<string | null>(null);
  const levels = useRef<number[]>([]);
  const seconds = useRef(0);                 // l'enregistreur l'oublie une fois arrêté
  const running = useRef(false);
  const sent = useRef(false);
  const [phase, setPhase] = useState<Phase>('starting');
  const [, redraw] = useState(0);

  const stop = useCallback(async () => {
    if (!running.current) return;
    running.current = false;
    setPhase('stopped');
    await recorder.stop().catch(() => {});
    await endRecordingMode();
  }, [recorder]);

  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    (async () => {
      try {
        await startRecordingMode();
        if (!mounted) { endRecordingMode(); return; }
        await recorder.prepareToRecordAsync();
        if (!mounted) return;                // le fichier, vide, part au prochain démarrage
        file.current = recorder.uri;
        recorder.record();
        running.current = true;
        setPhase('recording');
        // Pas avant : interroger un enregistreur qui se prépare fige l'app.
        timer = setInterval(() => {
          if (!running.current) return;
          const status = recorder.getStatus();
          if (!status.isRecording) return;
          seconds.current = status.durationMillis / 1000;
          levels.current.push(levelFromDb(status.metering));
          redraw(n => n + 1);
        }, 100);
      } catch (err: any) {
        console.warn('[Voix] Enregistrement impossible :', err.message);
        if (!mounted) return;
        Alert.alert('Enregistrement impossible', 'Le micro est peut-être utilisé par une autre app.');
        onClose();
      }
    })();
    const sub = AppState.addEventListener('change', s => { if (s === 'background') stop(); });
    return () => {
      mounted = false;
      running.current = false;
      clearInterval(timer);
      sub.remove();
      endRecordingMode();
      if (file.current && !sent.current) forgetFile(file.current);
    };
  }, []);

  // Durée maximale atteinte
  const full = seconds.current >= VOICE_MAX_SECONDS;
  useEffect(() => { if (full) stop(); }, [full, stop]);

  const send = async () => {
    if (sent.current) return;
    sent.current = true;
    await stop();
    if (!file.current) { onClose(); return; }
    onSend({ uri: file.current, seconds: seconds.current, levels: resample(levels.current) });
  };

  const tooShort = seconds.current < MIN_SECONDS;
  const recent = [...Array(BARS).fill(0), ...levels.current].slice(-BARS);
  return (
    <View style={styles.bar}>
      <TouchableOpacity style={styles.cancel} onPress={onClose} accessibilityRole="button">
        <Text style={styles.cancelText} maxFontSizeMultiplier={1.3}>Annuler</Text>
      </TouchableOpacity>
      <View style={styles.middle}>
        <Text
          style={[styles.time, phase === 'recording' && styles.recording]}
          accessibilityLabel={LABEL[phase]}
        >
          {phase === 'recording' ? '●' : phase === 'stopped' ? '■' : '○'} {clock(seconds.current)}
        </Text>
        <Waveform levels={recent} />
      </View>
      <TouchableOpacity
        style={[styles.send, tooShort && styles.disabled]}
        onPress={send}
        disabled={tooShort}
        accessibilityRole="button"
        accessibilityLabel="Envoyer le message vocal"
      >
        <Text style={styles.sendText}>↑</Text>
      </TouchableOpacity>
    </View>
  );
}

const useStyles = makeStyles(t => ({
  bar: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  cancel: { minHeight: TOUCH, paddingHorizontal: 8, justifyContent: 'center' },
  cancelText: { color: t.danger, fontSize: 16, fontWeight: '600' },
  middle: {
    flex: 1, minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, borderRadius: TOUCH / 2, backgroundColor: t.surface,
    borderWidth: 1, borderColor: t.border,
  },
  time: { color: t.textSoft, fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
  recording: { color: t.danger },
  send: {
    width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center',
  },
  disabled: { opacity: 0.4 },
  sendText: { color: t.onAccent, fontSize: 20, fontWeight: '700' },
}));
