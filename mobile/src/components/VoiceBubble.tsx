/** Message vocal dans une bulle : lecture, avancement, durée. */
import React from 'react';
import { ActivityIndicator, Alert, Text, TouchableOpacity, View } from 'react-native';
import { clock, type MediaRef } from '../services/content';
import { MediaGone } from '../services/media';
import { makeStyles, useTheme, TOUCH } from '../services/theme';
import { useVoice, voicePlayer } from '../services/voice';
import { Waveform } from './Waveform';

interface Props {
  convId: string;
  media: MediaRef;
  seconds: number;
  levels: number[];
  onLongPress?: () => void;
}

export function VoiceBubble({ convId, media, seconds, levels, onLongPress }: Props) {
  const styles = useStyles();
  const theme = useTheme();
  const { id, playing, loading, position } = useVoice(media.id);

  const toggle = () => voicePlayer.toggle(convId, media).catch(err => {
    Alert.alert('Lecture impossible', err instanceof MediaGone
      ? 'Ce message vocal n\'est plus disponible.'
      : 'Vérifiez votre connexion, puis réessayez.');
  });

  return (
    <View style={styles.row}>
      <TouchableOpacity
        style={styles.play}
        onPress={toggle}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={`${playing ? 'Mettre en pause' : 'Écouter'} le message vocal, ${clock(seconds)}`}
      >
        {loading
          ? <ActivityIndicator color={theme.onAccent} size="small" />
          : <Text style={styles.playText} maxFontSizeMultiplier={1.2}>{playing ? '❚❚' : '▶'}</Text>}
      </TouchableOpacity>
      <Waveform levels={levels} progress={id && seconds > 0 ? position / seconds : 0} />
      <Text style={styles.time}>{clock(id && !loading ? position : seconds)}</Text>
    </View>
  );
}

const useStyles = makeStyles(t => ({
  row: { width: 230, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 8 },
  play: {
    width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center',
  },
  playText: { color: t.onAccent, fontSize: 16 },
  time: { minWidth: 34, color: t.textSoft, fontSize: 13, textAlign: 'right', fontVariant: ['tabular-nums'] },
}));
