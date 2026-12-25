import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Linking, Platform, ScrollView,
  Switch, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../services/api';
import { useAuth } from '../services/authContext';
import { wipeAllCryptoState } from '../services/crypto';
import { wipeMessageStore } from '../services/messageStore';
import { shareExport } from '../services/dataExport';
import { getContactBook, stopSync, type ContactBook } from '../services/contactBook';
import { enableSync, ContactsDenied } from '../services/phonebook';
import { PRIVACY_URL, TERMS_URL } from '../services/legal';
import { openLink } from '../services/links';
import { shortDate } from '../services/dates';
import { makeStyles, useTheme, TOUCH, TOUCH_PRIMARY, INPUT_RESET } from '../services/theme';

const NAME_MAX = 30;   // comme le serveur (routes/account.js)

/** Champ « Votre nom », partagé par l'accueil d'un nouveau compte et le profil. */
function useNameField(onSaved: () => void) {
  const { user, updateDisplayName } = useAuth();
  const [name, setName] = useState(user?.displayName ?? '');
  const [saving, setSaving] = useState(false);
  const changed = name.trim() !== (user?.displayName ?? '');

  const save = async () => {
    setSaving(true);
    try {
      await updateDisplayName(name.trim() || null);
      onSaved();
    } catch (err: any) {
      Alert.alert('Nom non enregistré', err.message);
    } finally {
      setSaving(false);
    }
  };
  return { name, setName, saving, changed, save };
}

/** Proposé une fois, après la première connexion. */
export function NameStep({ onDone }: { onDone: () => void }) {
  const styles = useStyles();
  const theme = useTheme();
  const { name, setName, saving, save } = useNameField(onDone);
  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.step} keyboardShouldPersistTaps="handled">
        <Text style={styles.stepTitle}>Comment vous appelez-vous ?</Text>
        <Text style={styles.hint}>
          Vos contacts verront ce nom à la place de votre numéro. C'est facultatif, et vous
          pourrez le changer ou l'effacer à tout moment.
        </Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder="Votre nom ou un surnom"
          placeholderTextColor={theme.textFaint}
          maxLength={NAME_MAX}
          autoFocus
          autoComplete="name"
          textContentType="name"
          returnKeyType="done"
          accessibilityLabel="Votre nom"
        />
        <TouchableOpacity
          style={[styles.primary, (saving || !name.trim()) && styles.disabled]}
          onPress={save}
          disabled={saving || !name.trim()}
          accessibilityRole="button"
        >
          {saving
            ? <ActivityIndicator color={theme.onAccent} />
            : <Text style={styles.primaryText}>Continuer</Text>}
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondary} onPress={onDone} accessibilityRole="button">
          <Text style={styles.link}>Plus tard</Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export default function ProfileScreen({ onBack }: { onBack: () => void }) {
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { user, logout } = useAuth();
  const [saved, setSaved] = useState(false);
  const { name, setName, saving, changed, save } = useNameField(() => setSaved(true));
  const [book, setBook] = useState<ContactBook | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => { getContactBook().then(setBook); }, []);

  const runSync = async () => {
    setSyncing(true);
    try {
      setBook(await enableSync());
    } catch (err: any) {
      if (err instanceof ContactsDenied) {
        Alert.alert(
          'Accès aux contacts refusé',
          'Autorisez ROPE à lire vos contacts dans les réglages du téléphone, puis réessayez.',
          [
            { text: 'Annuler', style: 'cancel' },
            { text: 'Ouvrir les réglages', onPress: () => Linking.openSettings() },
          ]
        );
      } else {
        Alert.alert('Synchronisation impossible', err.message);
      }
    } finally {
      setSyncing(false);
    }
  };

  const toggleSync = (on: boolean) => {
    if (!on) {
      stopSync().then(setBook);
      return;
    }
    // Accord explicite, avant la question du système (Apple 5.1.1, RGPD art. 6.1.a)
    Alert.alert(
      'Synchroniser vos contacts ?',
      'Les numéros de votre carnet d\'adresses seront envoyés à notre serveur, dans l\'Union européenne, pour savoir qui a ROPE. Ils sont vérifiés puis oubliés aussitôt : rien n\'est enregistré ni partagé. Les noms ne quittent pas votre téléphone.',
      [
        { text: 'Annuler', style: 'cancel' },
        { text: 'Synchroniser', onPress: runSync },
      ]
    );
  };

  const handleExport = async () => {
    try {
      await shareExport(await api.account.export());
    } catch (err: any) {
      Alert.alert('Erreur', err.message);
    }
  };

  const handleDelete = () => {
    Alert.alert(
      'Supprimer le compte ?',
      'Toutes vos données seront effacées définitivement (RGPD). Les messages déjà reçus par vos contacts restent sur leurs téléphones. Cette action est irréversible.',
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Supprimer',
          style: 'destructive',
          onPress: async () => {
            try {
              await api.account.delete();
              // GDPR: wipe ALL local crypto state + decrypted history.
              // A re-registration must start from a clean slate — stale
              // identity keys / ratchet states would desync new sessions.
              await wipeAllCryptoState();
              await wipeMessageStore();
              await logout();
            } catch (err: any) {
              Alert.alert('Erreur', err.message);
            }
          },
        },
      ]
    );
  };

  const count = book?.matches.length ?? 0;
  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Retour"
        >
          <Text style={styles.icon}>←</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Profil et réglages</Text>
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.section}>Votre nom</Text>
        <View style={styles.nameRow}>
          <TextInput
            style={[styles.input, styles.nameInput]}
            value={name}
            onChangeText={(v) => { setName(v); setSaved(false); }}
            placeholder={`+·······${user?.phoneLast4 ?? ''}`}
            placeholderTextColor={theme.textFaint}
            maxLength={NAME_MAX}
            autoComplete="name"
            textContentType="name"
            returnKeyType="done"
            accessibilityLabel="Votre nom"
          />
          <TouchableOpacity
            style={[styles.saveBtn, (!changed || saving) && styles.disabled]}
            onPress={save}
            disabled={!changed || saving}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color={theme.onAccent} size="small" />
              : <Text style={styles.primaryText}>{saved && !changed ? '✓' : 'OK'}</Text>}
          </TouchableOpacity>
        </View>
        <Text style={styles.hint}>
          Facultatif. Vos contacts voient ce nom, sauf s'ils vous en ont donné un autre.
          Pour renommer un contact : ouvrez la conversation, puis ⋯.
        </Text>

        <Text style={styles.section}>Contacts</Text>
        <View style={styles.row}>
          <Text style={styles.rowText}>Synchroniser mes contacts</Text>
          {syncing
            ? <ActivityIndicator color={theme.accent} />
            : (
              <Switch
                value={book?.sync ?? false}
                onValueChange={toggleSync}
                disabled={!book}
                trackColor={{ true: theme.accentFill, false: theme.border }}
                accessibilityLabel="Synchroniser mes contacts"
              />
            )}
        </View>
        {book?.sync && (
          <TouchableOpacity style={styles.row} onPress={runSync} disabled={syncing} accessibilityRole="button">
            <Text style={styles.link}>Synchroniser maintenant</Text>
            <Text style={styles.rowInfo}>
              {count === 0 ? 'aucun contact sur ROPE' : `${count} contact${count > 1 ? 's' : ''} sur ROPE`}
              {book.lastSyncAt ? ` · ${shortDate(new Date(book.lastSyncAt).toISOString())}` : ''}
            </Text>
          </TouchableOpacity>
        )}
        <Text style={styles.hint}>
          Les étoiles ★ montrent avec qui vous échangez le plus en ce moment. Elles sont
          calculées sur ce téléphone, et personne d'autre ne les voit.
        </Text>

        <Text style={styles.section}>Vos données</Text>
        <TouchableOpacity style={styles.row} onPress={handleExport} accessibilityRole="button">
          <Text style={styles.link}>Exporter mes données (RGPD)</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.row} onPress={() => openLink(PRIVACY_URL)} accessibilityRole="link">
          <Text style={styles.link}>Confidentialité</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.row} onPress={() => openLink(TERMS_URL)} accessibilityRole="link">
          <Text style={styles.link}>Conditions d'utilisation</Text>
        </TouchableOpacity>

        <Text style={styles.section}>Compte</Text>
        <TouchableOpacity style={styles.row} onPress={logout} accessibilityRole="button">
          <Text style={styles.link}>Se déconnecter</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.row} onPress={handleDelete} accessibilityRole="button">
          <Text style={[styles.link, styles.destructive]}>Supprimer mon compte</Text>
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(t => ({
  container: { flex: 1, backgroundColor: t.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 8, paddingBottom: 8,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  iconBtn: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  icon: { color: t.accent, fontSize: 24 },
  headerTitle: { flex: 1, color: t.text, fontSize: 18, fontWeight: '700' },
  content: { paddingHorizontal: 20 },
  section: {
    color: t.textSoft, fontSize: 13, fontWeight: '600', textTransform: 'uppercase',
    letterSpacing: 0.8, marginTop: 28, marginBottom: 8,
  },
  hint: { color: t.textSoft, fontSize: 14, lineHeight: 20, marginTop: 8 },
  nameRow: { flexDirection: 'row', gap: 8 },
  nameInput: { flex: 1 },
  input: {
    minHeight: TOUCH_PRIMARY, backgroundColor: t.surface, color: t.text, fontSize: 17, ...INPUT_RESET,
    borderWidth: 1, borderColor: t.border, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10,
  },
  saveBtn: {
    minWidth: 64, minHeight: TOUCH_PRIMARY, borderRadius: 12, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center',
  },
  row: {
    minHeight: TOUCH_PRIMARY, flexDirection: 'row', alignItems: 'center',
    alignContent: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingVertical: 6,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  rowText: { flexShrink: 1, color: t.text, fontSize: 16 },
  rowInfo: { color: t.textFaint, fontSize: 13 },
  link: { color: t.accent, fontSize: 16 },
  destructive: { color: t.danger },
  step: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 32, paddingVertical: 48, gap: 16 },
  stepTitle: { color: t.text, fontSize: 26, fontWeight: '800' },
  primary: {
    minHeight: TOUCH_PRIMARY, borderRadius: 12, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16,
  },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '700' },
  secondary: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.45 },
}));
