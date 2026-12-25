/**
 * Feuille d'actions en bas de l'écran. Remplace Alert.alert pour les menus :
 * sous Android, Alert n'affiche que trois boutons, les suivants disparaissent.
 */
import React, { useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, Text, TextInput, TouchableOpacity, View,
  type KeyboardTypeOptions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { makeStyles, useTheme, INPUT_RESET, TOUCH, TOUCH_PRIMARY } from '../services/theme';

interface SheetProps {
  visible: boolean;
  title: string;
  text?: string;
  onClose: () => void;
  /** iOS : feuille tout à fait refermée. Avant, le système refuse d'ouvrir autre chose par-dessus. */
  onClosed?: () => void;
  children: React.ReactNode;
}

export function Sheet({ visible, title, text, onClose, onClosed, children }: SheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} onDismiss={onClosed}>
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

/**
 * Referme la feuille, puis agit. iOS n'ouvre ni galerie, ni autre écran tant
 * qu'elle n'est pas tout à fait refermée : `onClosed` va à la feuille.
 */
export function useAfterSheet(close: () => void) {
  const next = useRef<(() => void) | null>(null);
  return {
    closeThen(action: () => void): void {
      close();
      if (Platform.OS === 'ios') next.current = action;
      else action();
    },
    onClosed(): void {
      const action = next.current;
      next.current = null;
      action?.();
    },
  };
}

/** `selected` : la ligne est un choix, coché ou non. */
export function SheetAction({ label, onPress, destructive, selected }: {
  label: string; onPress: () => void; destructive?: boolean; selected?: boolean;
}) {
  const styles = useStyles();
  return (
    <TouchableOpacity
      style={styles.action}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={selected === undefined ? undefined : { selected }}
    >
      <Text style={[styles.actionText, destructive && styles.destructive]}>{label}</Text>
      {selected && <Text style={styles.check}>✓</Text>}
    </TouchableOpacity>
  );
}

/** Un nom ou un numéro à écrire, et son bouton. */
export function SheetField({
  label, initial = '', placeholder, maxLength, keyboardType, action = 'Enregistrer', busy, onSave,
}: {
  label: string; initial?: string; placeholder?: string; maxLength: number; keyboardType?: KeyboardTypeOptions;
  action?: string; busy?: boolean; onSave: (text: string) => void;
}) {
  const styles = useStyles();
  const theme = useTheme();
  const [text, setText] = useState(initial);
  return (
    <>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={setText}
        placeholder={placeholder}
        placeholderTextColor={theme.textFaint}
        maxLength={maxLength}
        keyboardType={keyboardType}
        autoCorrect={false}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => onSave(text)}
        accessibilityLabel={label}
      />
      <TouchableOpacity
        style={[styles.save, busy && styles.busy]}
        onPress={() => onSave(text)}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={action}
      >
        {busy ? <ActivityIndicator color={theme.onAccent} /> : <Text style={styles.saveText}>{action}</Text>}
      </TouchableOpacity>
    </>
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
    minHeight: TOUCH + 4, flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 16, paddingVertical: 10,
    backgroundColor: t.raised, borderRadius: 12,
  },
  actionText: { flex: 1, color: t.text, fontSize: 16 },
  check: { color: t.accent, fontSize: 18, fontWeight: '700' },
  destructive: { color: t.danger },
  input: {
    minHeight: TOUCH_PRIMARY, backgroundColor: t.bg, color: t.text, fontSize: 17, ...INPUT_RESET,
    borderWidth: 1, borderColor: t.border, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10,
  },
  save: {
    minHeight: TOUCH_PRIMARY, borderRadius: 12, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center',
  },
  busy: { opacity: 0.6 },
  saveText: { color: t.onAccent, fontSize: 16, fontWeight: '700' },
  cancel: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  cancelText: { color: t.accent, fontSize: 16, fontWeight: '700' },
}));
