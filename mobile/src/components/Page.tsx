/** Écran simple : une flèche de retour, un titre, et au besoin un bouton en bas. */
import React from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Platform, Text, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { makeStyles, useTheme, TOUCH, TOUCH_PRIMARY } from '../services/theme';

interface Props {
  title: string;
  onBack: () => void;
  action?: { label: string; onPress: () => void; disabled: boolean; busy: boolean };
  children: React.ReactNode;
}

export function Page({ title, onBack, action, children }: Props) {
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const off = action && (action.disabled || action.busy);
  return (
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.back}
          accessibilityRole="button"
          accessibilityLabel="Retour"
        >
          <Text style={styles.arrow}>←</Text>
        </TouchableOpacity>
        <Text style={styles.title} accessibilityRole="header">{title}</Text>
      </View>
      {children}
      {action && (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <TouchableOpacity
            style={[styles.primary, off && styles.disabled]}
            onPress={action.onPress}
            disabled={off}
            accessibilityRole="button"
            accessibilityState={{ disabled: off }}
          >
            {action.busy
              ? <ActivityIndicator color={theme.onAccent} />
              : <Text style={styles.primaryText}>{action.label}</Text>}
          </TouchableOpacity>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(t => ({
  page: { flex: 1, backgroundColor: t.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingBottom: 8, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: t.line,
  },
  back: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  arrow: { color: t.accent, fontSize: 24 },
  title: { flex: 1, color: t.text, fontSize: 18, fontWeight: '700' },
  footer: { paddingTop: 12, paddingHorizontal: 20, borderTopWidth: 1, borderTopColor: t.line },
  primary: {
    minHeight: TOUCH_PRIMARY, borderRadius: 12, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center',
  },
  primaryText: { color: t.onAccent, fontSize: 17, fontWeight: '700' },
  disabled: { opacity: 0.45 },
}));
