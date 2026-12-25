/** Choix des personnes d'un groupe, parmi ses conversations et son carnet d'adresses. */
import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Text, TouchableOpacity, View } from 'react-native';
import { api } from '../services/api';
import { contactLabel } from '../services/contact';
import type { ContactBook } from '../services/contactBook';
import { getCachedConversations, refreshConversations } from '../services/conversationCache';
import { makeStyles, TOUCH } from '../services/theme';

/** `phone` : contact du carnet, avec qui l'on n'a pas encore de conversation. */
export interface Candidate { id: string; name: string; phone?: string }

/** Contacts que l'on peut ajouter, par ordre alphabétique. */
export function useCandidates(selfId: string, book: ContactBook | null, exclude?: ReadonlySet<string>): Candidate[] {
  const [contacts, setContacts] = useState<any[]>([]);
  useEffect(() => {
    let mounted = true;
    const show = (list: any[]) => {
      if (mounted) setContacts(list.filter(c => !c.group && !c.contact_deleted));
    };
    // La liste gardée d'abord, puis celle du serveur : elle connaît un contact ajouté à l'instant
    getCachedConversations<any>(selfId).then(show)
      .then(() => refreshConversations<any>(selfId)).then(show)
      .catch(() => {});
    return () => { mounted = false; };
  }, [selfId]);
  return useMemo(() => {
    const known = new Map<string, Candidate>();
    for (const m of book?.matches ?? []) known.set(m.id, { id: m.id, name: book?.nicknames[m.id] ?? m.name, phone: m.phone });
    for (const c of contacts) known.set(c.contact_id, { id: c.contact_id, name: contactLabel(c, book) });
    return [...known.values()]
      .filter(c => c.id !== selfId && !exclude?.has(c.id))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [contacts, book, exclude, selfId]);
}

/** Le serveur n'accepte que ses contacts : une conversation est créée avec ceux du carnet. */
export async function makeContacts(chosen: Candidate[]): Promise<void> {
  for (const c of chosen) if (c.phone) await api.contacts.find(c.phone);
}

interface Props {
  candidates: Candidate[];
  chosen: ReadonlySet<string>;
  onToggle: (id: string) => void;
  header?: React.ReactElement;
  empty: string;
}

export function ContactPicker({ candidates, chosen, onToggle, header, empty }: Props) {
  const styles = useStyles();
  return (
    <FlatList
      style={styles.list}
      data={candidates}
      extraData={[chosen, styles]}
      keyExtractor={c => c.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={header}
      ListEmptyComponent={<Text style={styles.empty}>{empty}</Text>}
      renderItem={({ item }) => {
        const on = chosen.has(item.id);
        return (
          <TouchableOpacity
            style={styles.row}
            onPress={() => onToggle(item.id)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            accessibilityLabel={item.name}
          >
            <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
            <View style={[styles.box, on && styles.boxOn]}>
              {on && <Text style={styles.check} maxFontSizeMultiplier={1.2}>✓</Text>}
            </View>
          </TouchableOpacity>
        );
      }}
    />
  );
}

const useStyles = makeStyles(t => ({
  list: { flex: 1 },
  row: {
    minHeight: TOUCH + 8, flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 20, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: t.line,
  },
  name: { flex: 1, color: t.text, fontSize: 17 },
  box: {
    width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: t.textFaint,
    alignItems: 'center', justifyContent: 'center',
  },
  boxOn: { backgroundColor: t.accentFill, borderColor: t.accentFill },
  check: { color: t.onAccent, fontSize: 14, fontWeight: '700' },
  empty: { color: t.textSoft, fontSize: 15, lineHeight: 22, textAlign: 'center', padding: 32 },
}));
