import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity,
  RefreshControl, TextInput, Alert, AppState, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { getHistory } from '../services/messageStore';
import { onNewMessage, offNewMessage, onReconnect, offReconnect } from '../services/socket';
import { createCatchUp, type CatchUp } from '../services/catchUp';
import { affinityScore, starsFor } from '../services/affinity';
import { contactLabel } from '../services/contact';
import { getContactBook, type ContactBook, type PhonebookMatch } from '../services/contactBook';
import { refreshSync } from '../services/phonebook';
import { getPrefs, setPrefs, type Prefs } from '../services/prefs';
import { shortDate } from '../services/dates';
import { toE164 } from '../services/phone';
import { getCachedConversations, refreshConversations } from '../services/conversationCache';
import { unreadLabel, unreadSpoken } from '../services/unread';
import { openLegalPage, PRIVACY_URL, TERMS_URL } from '../services/legal';
import { makeStyles, useTheme, TOUCH, INPUT_RESET } from '../services/theme';
import { Stars } from '../components/Stars';
import { OfflineBanner } from '../components/OfflineBanner';

interface Conversation {
  conversation_id: string;
  contact_id: string;
  display_name: string | null;
  phone_last4: string;
  public_key: string;
  last_ciphertext: string | null;
  last_message_at: string | null;
  contact_deleted?: boolean;
  unread_count?: number;       // absent si le serveur n'est pas à jour
}

// Compte supprimé : la conversation ne vaut que par ce qui reste sur ce
// téléphone. Sans historique local (jamais lu ici, ou supprimé), on la masque.
async function withoutEmptyDeleted(list: Conversation[]): Promise<Conversation[]> {
  const kept = await Promise.all(list.map(async c =>
    !c.contact_deleted || (await getHistory(c.conversation_id)).length > 0));
  return list.filter((_, i) => kept[i]);
}

const SORTS: Array<{ value: Prefs['sort']; label: string }> = [
  { value: 'recent', label: 'Récents' },
  { value: 'closest', label: '★ Proches' },
];

/** Hauteur de la barre « Ajouter par numéro », avant sa mesure exacte. */
const ADD_BAR = TOUCH + 25;

interface Props {
  onOpenConversation: (conv: Conversation, book: ContactBook | null) => void;
  onOpenProfile: () => void;
}

export default function ConversationListScreen({ onOpenConversation, onOpenProfile }: Props) {
  const { user } = useAuth();
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [searchPhone, setSearchPhone] = useState('');
  const [searching, setSearching] = useState(false);
  const [offline, setOffline] = useState(false);
  const [book, setBook] = useState<ContactBook | null>(null);
  const [scores, setScores] = useState<Record<string, number>>({});   // conversation_id → score
  const [sort, setSort] = useState<Prefs['sort']>('recent');
  const catchUpRef = useRef<CatchUp | null>(null);
  const window = useWindowDimensions();
  const listRef = useRef<FlatList>(null);
  const [listHeight, setListHeight] = useState(0);
  const [addBar, setAddBar] = useState(ADD_BAR);
  // « Ajouter par numéro » attend au-dessus de la liste : tirer un peu le
  // découvre, tirer plus met à jour. Sans conversation, il reste affiché.
  const hiding = conversations.length > 0;
  // iOS réutilise d'anciennes listes et ignore souvent `contentOffset` : la
  // position est redonnée une fois la liste mesurée, tant qu'on n'y a pas touché.
  const touched = useRef(false);
  useEffect(() => { touched.current = false; }, [hiding]);
  useEffect(() => {
    if (hiding && listHeight > 0 && !touched.current) {
      listRef.current?.scrollToOffset({ offset: addBar, animated: false });
    }
  }, [hiding, listHeight, addBar]);

  const loadConversations = useCallback(async () => {
    try {
      setConversations(await withoutEmptyDeleted(await refreshConversations<Conversation>(user!.id)));
      setOffline(false);
    } catch (err: any) {
      console.warn('Failed to load conversations', err.message);
      setOffline(isTransient(err));
      throw err;
    }
  }, [user!.id]);

  useEffect(() => {
    const catchUp = createCatchUp(loadConversations, isTransient);
    catchUpRef.current = catchUp;
    // La dernière liste connue d'abord : l'app s'ouvre aussi sans réseau
    getCachedConversations<Conversation>(user!.id)
      .then(withoutEmptyDeleted)
      .then(cached => setConversations(prev => (prev.length ? prev : cached)));
    catchUp.request();
    // Refresh the list on a new message, and whenever the socket or the app
    // comes back: what arrived meanwhile was never delivered live
    onNewMessage(() => { catchUp.request(); });
    onReconnect(() => { catchUp.request(); });
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') catchUp.request();
    });
    return () => {
      catchUp.stop();
      offNewMessage();
      offReconnect();
      appStateSub.remove();
    };
  }, [loadConversations]);

  // Noms et tri, puis carnet d'adresses si l'utilisateur l'a activé
  useEffect(() => {
    let mounted = true;
    getPrefs().then(p => { if (mounted) setSort(p.sort); });
    getContactBook()
      .then(b => { if (mounted) setBook(b); })
      .then(refreshSync)
      .then(b => { if (mounted) setBook(b); })
      .catch((err: any) => console.warn('[Contacts] Synchronisation reportée :', err.message));
    return () => { mounted = false; };
  }, []);

  // Étoiles : après l'affichage de la liste, une conversation à la fois (chaque
  // historique est déchiffré au premier passage, puis gardé en mémoire)
  useEffect(() => {
    let current = true;
    (async () => {
      const next: Record<string, number> = {};
      for (const c of conversations) {
        const history = await getHistory(c.conversation_id).catch(() => []);
        if (!current) return;
        next[c.conversation_id] = affinityScore(history, user!.id);
      }
      setScores(next);
    })();
    return () => { current = false; };
  }, [conversations, user]);

  const stars = useMemo(() => starsFor(scores), [scores]);
  const sorted = useMemo(() => {
    if (sort === 'recent') return conversations;   // déjà trié par le serveur
    return [...conversations].sort((a, b) =>
      (scores[b.conversation_id] ?? 0) - (scores[a.conversation_id] ?? 0));
  }, [conversations, scores, sort]);

  // Contacts du carnet qui ont ROPE, sans conversation pour l'instant
  const toDiscover = useMemo(() => {
    const known = new Set(conversations.map(c => c.contact_id));
    return (book?.matches ?? [])
      .filter(m => !known.has(m.id))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [book, conversations]);

  const changeSort = (value: Prefs['sort']) => {
    setSort(value);
    setPrefs({ sort: value });
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await catchUpRef.current?.request();
    setRefreshing(false);
  };

  const findConversation = async (phone: string): Promise<Conversation> => {
    const result = await api.contacts.find(phone);
    return {
      conversation_id: result.conversationId,
      contact_id: result.user.id,
      display_name: result.user.displayName,
      phone_last4: result.user.phoneLast4,
      public_key: result.user.publicKey,
      last_ciphertext: null,
      last_message_at: null,
    };
  };

  const handleSearch = async () => {
    if (!searchPhone.trim()) return;
    setSearching(true);
    try {
      // « 0471 23 45 67 » suffit : l'indicatif est celui de l'utilisateur
      const phone = toE164(searchPhone, await SecureStore.getItemAsync('state_owner_phone'));
      if (!phone) {
        Alert.alert('Numéro invalide', 'Vérifiez le numéro, par exemple +32 471 23 45 67.');
        return;
      }
      const conv = await findConversation(phone);
      setConversations(prev =>
        prev.some(c => c.conversation_id === conv.conversation_id) ? prev : [conv, ...prev]);
      setSearchPhone('');
    } catch (err: any) {
      if (isTransient(err)) Alert.alert('Erreur', err.message);
      else Alert.alert('Introuvable', 'Ce numéro n\'est pas inscrit sur ROPE.');
    } finally {
      setSearching(false);
    }
  };

  const openMatch = async (match: PhonebookMatch) => {
    try {
      onOpenConversation(await findConversation(match.phone), book);
    } catch (err: any) {
      Alert.alert('Conversation impossible', err.message);
    }
  };

  const renderItem = ({ item }: { item: Conversation }) => {
    const label = contactLabel(item, book);
    const unread = item.unread_count ?? 0;
    return (
      <TouchableOpacity
        style={[styles.item, unread > 0 && styles.itemUnread]}
        onPress={() => onOpenConversation(item, book)}
        accessibilityRole="button"
      >
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>
            {item.contact_deleted ? '–' : label.replace(/^[+·]+/, '').charAt(0).toUpperCase()}
          </Text>
        </View>
        <View style={styles.itemContent}>
          <View style={styles.nameLine}>
            <Text style={[styles.itemName, unread > 0 && styles.itemNameUnread]} numberOfLines={1}>{label}</Text>
            <Stars count={stars[item.conversation_id] ?? 0} />
          </View>
          <Text style={[styles.itemPreview, unread > 0 && styles.itemPreviewUnread]} numberOfLines={1}>
            {item.contact_deleted ? 'Historique conservé sur ce téléphone'
              : item.last_ciphertext ? '🔒 Message chiffré' : 'Démarrer la conversation'}
          </Text>
        </View>
        <View style={styles.itemEnd}>
          {item.last_message_at && (
            <Text style={styles.itemTime}>{shortDate(item.last_message_at)}</Text>
          )}
          {unread > 0 && (
            <View style={styles.count}>
              <Text style={styles.countText} accessibilityLabel={unreadSpoken(unread)}>
                {unreadLabel(unread)}
              </Text>
            </View>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <Text style={styles.headerTitle}>ROPE</Text>
        <TouchableOpacity
          onPress={onOpenProfile}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Menu : profil et réglages"
        >
          <Text style={styles.menuText}>⋯</Text>
        </TouchableOpacity>
      </View>

      <OfflineBanner text="Pas de connexion. Vos conversations se mettront à jour à son retour." />

      <FlatList
        key={hiding ? 'liste' : 'vide'}
        ref={listRef}
        data={sorted}
        extraData={[stars, book, theme]}
        keyExtractor={(item) => item.conversation_id}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        contentOffset={{ x: 0, y: hiding ? ADD_BAR : 0 }}
        onScrollBeginDrag={() => { touched.current = true; }}
        contentContainerStyle={hiding && { minHeight: (listHeight || window.height) + addBar }}
        onLayout={e => setListHeight(e.nativeEvent.layout.height)}
        snapToOffsets={hiding ? [0, addBar] : undefined}
        snapToStart={false}
        snapToEnd={false}
        ListHeaderComponent={
          <View>
            <View style={styles.searchBar} onLayout={e => setAddBar(e.nativeEvent.layout.height)}>
              <TextInput
                style={styles.searchInput}
                placeholder="Ajouter par numéro"
                placeholderTextColor={theme.textFaint}
                keyboardType="phone-pad"
                value={searchPhone}
                onChangeText={setSearchPhone}
                onSubmitEditing={handleSearch}
                accessibilityLabel="Numéro du contact à ajouter"
              />
              <TouchableOpacity
                style={[styles.searchBtn, searching && styles.disabled]}
                onPress={handleSearch}
                disabled={searching}
                accessibilityRole="button"
                accessibilityLabel="Ajouter"
              >
                {searching
                  ? <ActivityIndicator color={theme.onAccent} size="small" />
                  : <Text style={styles.searchBtnText}>+</Text>}
              </TouchableOpacity>
            </View>
            {conversations.length > 1 && (
              <View style={styles.sortBar}>
                {SORTS.map(o => (
                  <TouchableOpacity
                    key={o.value}
                    style={[styles.sortBtn, sort === o.value && styles.sortBtnOn]}
                    onPress={() => changeSort(o.value)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: sort === o.value }}
                  >
                    <Text style={[styles.sortText, sort === o.value && styles.sortTextOn]}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        }
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={theme.accent} />
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {offline ? 'Pas de connexion.' : 'Aucune conversation.'}
            </Text>
            <Text style={styles.emptyHint}>
              {offline
                ? 'Vos conversations s\'afficheront au retour du réseau.'
                : 'Ajoutez un contact en entrant son numéro ci-dessus, ou synchronisez vos contacts depuis le menu ⋯.'}
            </Text>
          </View>
        }
        ListFooterComponent={toDiscover.length === 0 ? null : (
          <View>
            <Text style={styles.section}>Vos contacts sur ROPE</Text>
            {toDiscover.map(m => (
              <TouchableOpacity
                key={m.id}
                style={styles.item}
                onPress={() => openMatch(m)}
                accessibilityRole="button"
              >
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{m.name.charAt(0).toUpperCase()}</Text>
                </View>
                <View style={styles.itemContent}>
                  <Text style={styles.itemName} numberOfLines={1}>{m.name}</Text>
                  <Text style={styles.itemPreview}>Démarrer la conversation</Text>
                </View>
              </TouchableOpacity>
            ))}
          </View>
        )}
      />

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom - 8, 4) }]}>
        <Text style={styles.footerText}>
          🔒 Chiffré de bout en bout · Hébergé dans l'UE
        </Text>
        {/* Liens légaux toujours visibles (Apple 5.1.1, Google Play) */}
        <View style={styles.footerLinks}>
          <TouchableOpacity
            style={styles.footerBtn}
            onPress={() => openLegalPage(PRIVACY_URL)}
            accessibilityRole="link"
          >
            <Text style={styles.footerLink}>Confidentialité</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.footerBtn}
            onPress={() => openLegalPage(TERMS_URL)}
            accessibilityRole="link"
          >
            <Text style={styles.footerLink}>Conditions d'utilisation</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const useStyles = makeStyles(t => ({
  container: { flex: 1, backgroundColor: t.bg },
  header: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingLeft: 20, paddingRight: 8, paddingBottom: 6,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  headerTitle: { fontSize: 24, fontWeight: '800', color: t.accent },
  iconBtn: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  menuText: { color: t.accent, fontSize: 24, fontWeight: '700' },
  searchBar: {
    flexDirection: 'row', gap: 8,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  searchInput: {
    flex: 1, minHeight: TOUCH, backgroundColor: t.surface,
    borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8,
    color: t.text, fontSize: 16, ...INPUT_RESET, borderWidth: 1, borderColor: t.border,
  },
  searchBtn: {
    minWidth: TOUCH + 4, minHeight: TOUCH, backgroundColor: t.accentFill,
    borderRadius: 12, alignItems: 'center', justifyContent: 'center',
  },
  searchBtnText: { color: t.onAccent, fontSize: 24, fontWeight: '400' },
  disabled: { opacity: 0.45 },
  sortBar: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  sortBtn: {
    minHeight: TOUCH, paddingHorizontal: 16, borderRadius: TOUCH / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  sortBtnOn: { backgroundColor: t.avatar },
  sortText: { color: t.textSoft, fontSize: 15 },
  sortTextOn: { color: t.accent, fontWeight: '700' },
  item: {
    minHeight: 72, flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  itemUnread: { backgroundColor: t.infoBg },
  avatar: {
    width: 48, height: 48, borderRadius: 24, backgroundColor: t.avatar,
    alignItems: 'center', justifyContent: 'center', marginRight: 12,
  },
  avatarText: { color: t.accent, fontSize: 19, fontWeight: '700' },
  itemContent: { flex: 1 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 },
  itemName: { flexShrink: 1, color: t.text, fontSize: 17, fontWeight: '600' },
  itemNameUnread: { fontWeight: '800' },
  itemPreview: { color: t.textFaint, fontSize: 14 },
  itemPreviewUnread: { color: t.textSoft },
  itemEnd: { alignItems: 'flex-end', gap: 5, marginLeft: 8 },
  itemTime: { color: t.textFaint, fontSize: 13 },
  count: {
    minWidth: 28, minHeight: 28, borderRadius: 14, paddingHorizontal: 8,
    alignItems: 'center', justifyContent: 'center', backgroundColor: t.border,
  },
  countText: { color: t.textSoft, fontSize: 16, fontWeight: '600' },
  section: {
    color: t.textSoft, fontSize: 13, fontWeight: '600', textTransform: 'uppercase',
    letterSpacing: 0.8, paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8,
  },
  empty: { alignItems: 'center', paddingTop: 80 },
  emptyText: { color: t.textSoft, fontSize: 17, marginBottom: 8 },
  emptyHint: { color: t.textFaint, fontSize: 14, lineHeight: 20, textAlign: 'center', paddingHorizontal: 32 },
  footer: { paddingTop: 8, alignItems: 'center', borderTopWidth: 1, borderTopColor: t.line },
  footerText: { color: t.textFaint, fontSize: 12 },
  footerLinks: { flexDirection: 'row', gap: 8 },
  footerBtn: { minHeight: TOUCH, paddingHorizontal: 8, justifyContent: 'center' },
  footerLink: { color: t.accent, fontSize: 14 },
}));
