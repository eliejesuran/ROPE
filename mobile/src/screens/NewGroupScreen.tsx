/** Nouveau groupe : son nom, sa propre description, et qui en fait partie. */
import React, { useRef, useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import { ContactPicker, makeContacts, useCandidates } from '../components/ContactPicker';
import { Page } from '../components/Page';
import { useAuth } from '../services/authContext';
import type { ContactBook } from '../services/contactBook';
import { GROUP_NAME_MAX, TAG_MAX } from '../services/content';
import { createGroup, GROUP_MAX } from '../services/groups';
import { INPUT_RESET, makeStyles, TOUCH_PRIMARY, useTheme } from '../services/theme';

interface Props {
  book: ContactBook | null;
  onCreated: (groupId: string) => void;
  onBack: () => void;
}

export default function NewGroupScreen({ book, onCreated, onBack }: Props) {
  const { user } = useAuth();
  const styles = useStyles();
  const theme = useTheme();
  const candidates = useCandidates(user!.id, book);
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // Gardé après une réponse perdue : réessayer retrouve le même groupe
  const groupId = useRef(Crypto.randomUUID());

  const toggle = (id: string) => {
    if (busy) return;
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    if (next.size > GROUP_MAX - 1) {
      Alert.alert('Groupe complet', `Un groupe compte ${GROUP_MAX} personnes au plus, vous compris.`);
      return;
    }
    groupId.current = Crypto.randomUUID();
    setChosen(next);
  };

  const create = async () => {
    setBusy(true);
    try {
      const people = candidates.filter(c => chosen.has(c.id));
      await makeContacts(people);
      await createGroup(groupId.current, user!.id, name, people.map(c => c.id), tag);
      onCreated(groupId.current);
    } catch (err: any) {
      Alert.alert('Groupe non créé', err.message);
      setBusy(false);
    }
  };

  return (
    <Page
      title="Nouveau groupe"
      onBack={onBack}
      action={{
        label: chosen.size ? `Créer le groupe (${chosen.size + 1} personnes)` : 'Créer le groupe',
        onPress: create, disabled: !name.trim() || chosen.size === 0, busy,
      }}
    >
      <ContactPicker
        candidates={candidates}
        chosen={chosen}
        onToggle={toggle}
        empty="Ajoutez d'abord un contact par son numéro, depuis la liste des conversations."
        header={(
          <View style={styles.form}>
            <Text style={styles.label}>Nom du groupe</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder="Famille, Équipe du samedi…"
              placeholderTextColor={theme.textFaint}
              maxLength={GROUP_NAME_MAX}
              autoCorrect={false}
              accessibilityLabel="Nom du groupe"
            />
            <Text style={styles.label}>Votre description dans ce groupe (facultatif)</Text>
            <TextInput
              style={styles.input}
              value={tag}
              onChangeText={setTag}
              placeholder="Trésorier, Papa de Léa…"
              placeholderTextColor={theme.textFaint}
              maxLength={TAG_MAX}
              autoCorrect={false}
              accessibilityLabel="Votre description dans ce groupe"
            />
            <Text style={styles.hint}>Affichée en couleur à côté de votre nom, pour ce groupe seulement.</Text>
            <Text style={styles.label}>Membres</Text>
          </View>
        )}
      />
    </Page>
  );
}

const useStyles = makeStyles(t => ({
  form: { paddingHorizontal: 20, paddingTop: 16, gap: 8 },
  label: { color: t.textSoft, fontSize: 14, fontWeight: '600', marginTop: 8 },
  input: {
    minHeight: TOUCH_PRIMARY, backgroundColor: t.surface, color: t.text, fontSize: 17, ...INPUT_RESET,
    borderWidth: 1, borderColor: t.border, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10,
  },
  hint: { color: t.textFaint, fontSize: 13, lineHeight: 18 },
}));
