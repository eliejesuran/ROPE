/** Photos d'une conversation : dans une bulle, et en plein écran. */
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, ScrollView, Text, TouchableOpacity, useWindowDimensions, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { onConnectionChange } from '../services/connection';
import type { MediaRef } from '../services/content';
import { cachedPhoto, loadPhoto, MediaGone, NotAPhoto } from '../services/media';
import { hasMedia } from '../services/mediaFiles';
import { makeStyles, useTheme, TOUCH } from '../services/theme';

const MAX_WIDTH = 240;
const MAX_HEIGHT = 300;

/** `ask` : pas sur ce téléphone, et le groupe est réglé pour ne rien télécharger tout seul. */
type Loaded = { uri?: string; error?: 'gone' | 'later' | 'refused' | 'ask' };

function usePhoto(convId: string, media: MediaRef, auto = true): Loaded & { retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Loaded>({ uri: cachedPhoto(media.id) });

  useEffect(() => {
    if (state.uri) return;
    let mounted = true;
    setState({});
    (async () => {
      const allowed = auto || attempt > 0 || await hasMedia(convId, media.id);
      const next: Loaded = allowed ? { uri: await loadPhoto(convId, media) } : { error: 'ask' };
      if (mounted) setState(next);
    })()
      .catch(err => { if (mounted) setState({
        error: err instanceof MediaGone ? 'gone' : err instanceof NotAPhoto ? 'refused' : 'later',
      }); });
    return () => { mounted = false; };
  }, [convId, media.id, attempt, auto]);

  // Le réseau revient : la photo manquante arrive sans qu'on la demande
  const waiting = state.error === 'later';
  useEffect(() => {
    if (!waiting) return;
    return onConnectionChange(offline => { if (!offline) setAttempt(a => a + 1); });
  }, [waiting]);

  return { ...state, retry: () => setAttempt(a => a + 1) };
}

/** Place réservée d'avance : la conversation ne saute pas quand l'image arrive. */
function frame(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(MAX_WIDTH / width, MAX_HEIGHT / height);
  return {
    width: Math.max(120, Math.round(width * scale)),
    height: Math.max(80, Math.round(height * scale)),
  };
}

interface BubbleProps {
  convId: string;
  media: MediaRef;
  width: number;
  height: number;
  caption: string;
  auto?: boolean;            // faux : seulement si on la touche
  onOpen: () => void;
  onLongPress?: () => void;
}

const sizeLabel = (bytes: number): string =>
  (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} ko` : `${(bytes / 1_000_000).toFixed(1).replace('.', ',')} Mo`);

export function PhotoBubble({ convId, media, width, height, caption, auto, onOpen, onLongPress }: BubbleProps) {
  const styles = useStyles();
  const theme = useTheme();
  const { uri, error, retry } = usePhoto(convId, media, auto);
  return (
    <TouchableOpacity
      style={[styles.frame, frame(width, height)]}
      activeOpacity={0.8}
      onPress={uri ? onOpen : error === 'later' || error === 'ask' ? retry : undefined}
      onLongPress={onLongPress}
      accessibilityRole="imagebutton"
      accessibilityLabel={caption ? `Photo : ${caption}` : 'Photo'}
      accessibilityHint={error === 'ask' ? 'Toucher pour télécharger' : undefined}
    >
      {uri
        ? <Image source={{ uri }} style={styles.image} resizeMode="cover" resizeMethod="resize" />
        : error
          ? <Text style={styles.note}>
              {error === 'ask' ? `📷 Toucher pour télécharger (${sizeLabel(media.size)})`
                : error === 'gone' ? 'Cette photo n\'est plus disponible.'
                : error === 'refused' ? 'Cette photo ne peut pas être affichée.' : 'Photo non chargée. Toucher pour réessayer.'}
            </Text>
          : <ActivityIndicator color={theme.accent} />}
    </TouchableOpacity>
  );
}

export function PhotoViewer({ convId, media, caption, onClose }: {
  convId: string; media: MediaRef; caption: string; onClose: () => void;
}) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const { uri } = usePhoto(convId, media);
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait']}>
      <View style={styles.viewer}>
        {/* Pincer pour agrandir : iOS seulement */}
        <ScrollView
          maximumZoomScale={4}
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
        >
          {uri && (
            <Image
              source={{ uri }}
              style={{ width: screen.width, height: screen.height }}
              resizeMode="contain"
              accessibilityLabel={caption ? `Photo : ${caption}` : 'Photo'}
            />
          )}
        </ScrollView>
        <TouchableOpacity
          style={[styles.close, { top: insets.top + 8 }]}
          onPress={onClose}
          accessibilityRole="button"
        >
          <Text style={styles.closeText}>Fermer</Text>
        </TouchableOpacity>
        {caption !== '' && (
          <Text style={[styles.caption, { paddingBottom: Math.max(insets.bottom, 16) }]}>{caption}</Text>
        )}
      </View>
    </Modal>
  );
}

const useStyles = makeStyles(t => ({
  frame: {
    borderRadius: 10, overflow: 'hidden', backgroundColor: t.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  image: { width: '100%', height: '100%' },
  note: { color: t.textSoft, fontSize: 14, lineHeight: 20, textAlign: 'center', padding: 12 },
  // Fond noir dans les deux modes : une photo se regarde sur du noir
  viewer: { flex: 1, backgroundColor: '#000000' },
  close: {
    position: 'absolute', right: 12, minHeight: TOUCH, paddingHorizontal: 16, justifyContent: 'center',
    borderRadius: TOUCH / 2, backgroundColor: 'rgba(0,0,0,0.6)',
  },
  closeText: { color: '#ffffff', fontSize: 16, fontWeight: '700' },
  caption: {
    position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: 12, paddingHorizontal: 20,
    color: '#ffffff', fontSize: 16, lineHeight: 22, backgroundColor: 'rgba(0,0,0,0.6)',
  },
}));
