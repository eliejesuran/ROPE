/**
 * Feuille d'actions en bas de l'écran. Remplace Alert.alert pour les menus :
 * sous Android, Alert n'affiche que trois boutons, les suivants disparaissent.
 */
import React from 'react';
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, Text, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { makeStyles, TOUCH } from '../services/theme';

interface SheetProps {
  visible: boolean;
  title: string;
  text?: string;
  onClose: () => void;
  children: React.ReactNode;
}

export function Sheet({ visible, title, text, onClose, children }: SheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Fermer"
        />
        <View style={[styles.sheet, { marginBottom: Math.max(insets.bottom, 12) }]}>
          <Text style={styles.title}>{title}</Text>
          {text ? <Text style={styles.text}>{text}</Text> : null}
          {children}
          <TouchableOpacity style={styles.cancel} onPress={onClose} accessibilityRole="button">
            <Text style={styles.cancelText}>Annuler</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function SheetAction({ label, onPress, destructive }: {
  label: string; onPress: () => void; destructive?: boolean;
}) {
  const styles = useStyles();
  return (
    <TouchableOpacity style={styles.action} onPress={onPress} accessibilityRole="button">
      <Text style={[styles.actionText, destructive && styles.destructive]}>{label}</Text>
    </TouchableOpacity>
  );
}

const useStyles = makeStyles(t => ({
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: t.backdrop },
  sheet: {
    marginHorizontal: 12, padding: 16, gap: 8,
    backgroundColor: t.surface, borderRadius: 20, borderWidth: 1, borderColor: t.border,
  },
  title: { color: t.text, fontSize: 17, fontWeight: '700' },
  text: { color: t.textSoft, fontSize: 14, lineHeight: 20, marginBottom: 4 },
  action: {
    minHeight: TOUCH + 4, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10,
    backgroundColor: t.raised, borderRadius: 12,
  },
  actionText: { color: t.text, fontSize: 16 },
  destructive: { color: t.danger },
  cancel: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  cancelText: { color: t.accent, fontSize: 16, fontWeight: '700' },
}));
