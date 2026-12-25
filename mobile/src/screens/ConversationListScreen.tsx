import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, FlatList, TouchableOpacity,
  RefreshControl, Alert, AppState, Keyboard, useWindowDimensions,
} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { getHistory } from '../services/messageStore';
import {
  offGroupEvent, offNewMessage, offReconnect, onGroupEvent, onNewMessage, onReconnect,
} from '../services/socket';
import { createCatchUp, type CatchUp } from '../services/catchUp';
import { affinityScore, starsFor } from '../services/affinity';
import { contactLabel } from '../services/contact';
import { getContactBook, type ContactBook, type PhonebookMatch } from '../services/contactBook';
import { refreshSync } from '../services/phonebook';
import { getPrefs, setPrefs, type Prefs } from '../services/prefs';
import { shortDate } from '../services/dates';
import { toE164 } from '../services/phone';
import { getCachedConversations, markUnread, refreshConversations } from '../services/conversationCache';
import { previewOf, receiveUnread, type Preview } from '../services/inbox';
import { allGroups, groupLabel, memberLabel, NOTE } from '../services/groupStore';
import { previewOfGroup, receiveUnreadGroup, type GroupRow } from '../services/groups';
import { outbox } from '../services/outbox';
import { unreadLabel, unreadSpoken } from '../services/unread';
import { PRIVACY_URL, TERMS_URL } from '../services/legal';
import { openLink } from '../services/links';
import type { AnyMessage } from '../services/searchAll';
import { makeStyles, useTheme, TOUCH } from '../services/theme';
import { Stars } from '../components/Stars';
import { OfflineBanner } from '../components/OfflineBanner';
import { SearchEverywhere } from '../components/SearchEverywhere';
import { Sheet, SheetAction, SheetField, useAfterSheet } from '../components/Sheet';
import { SwipeRow } from '../components/SwipeRow';
import { useGroups } from '../components/useGroups';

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
  marked_unread?: boolean;     // à la main, en la glissant (conversationCache.ts)
  group?: undefined;
}

/** Une ligne de la liste : une personne, ou un groupe. */
type Line = Conversation | (GroupRow & { marked_unread?: boolean });

// Compte supprimé : la conversation ne vaut que par ce qui reste sur ce
// téléphone. Sans historique local (jamais lu ici, ou supprimé), on la masque.
async function withoutEmptyDeleted(list: Line[]): Promise<Line[]> {
  const kept = await Promise.all(list.map(async c =>
    c.group || !c.contact_deleted || (await getHistory(c.conversation_id)).length > 0));
  return list.filter((_, i) => kept[i]);
}

const SORTS: Array<{ value: Prefs['sort']; label: string }> = [
  { value: 'recent', label: 'Récents' },
  { value: 'closest', label: '★ Proches' },
];

/** Hauteur de la barre de recherche, avant sa mesure exacte. */
const SEARCH_BAR = TOUCH + 25;
const ADD_BUTTON = 60;

interface Props {
  /** Recherche à reprendre, au retour d'un message trouvé. */
  initialQuery?: string;
  /** `picked` : message à montrer, et la recherche qui l'a trouvé. */
  onOpenConversation: (conv: Line, book: ContactBook | null, picked?: { id: string; query: string }) => void;
  onNewGroup: (book: ContactBook | null) => void;
  onOpenProfile: () => void;
}

export default function ConversationListScreen({ initialQuery, onOpenConversation, onNewGroup, onOpenProfile }: Props) {
  const { user } = useAuth();
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [conversations, setConversations] = useState<Line[]>([]);
  const groups = useGroups();
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState(initialQuery ?? null);   // null : fermée ; sinon, ce qu'elle cherche en s'ouvrant
  // Bouton ＋ : une seule feuille dont le contenu change
  const [sheet, setSheet] = useState<'choice' | 'number'>('choice');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const attempt = useRef(0);                       // feuille refermée : la réponse n'intéresse plus
  const [offline, setOffline] = useState(false);
  const [book, setBook] = useState<ContactBook | null>(null);
  const [scores, setScores] = useState<Record<string, number>>({});   // conversation_id → score
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [sort, setSort] = useState<Prefs['sort']>('recent');
  const catchUpRef = useRef<CatchUp | null>(null);
  const window = useWindowDimensions();
  const listRef = useRef<FlatList>(null);
  const [listHeight, setListHeight] = useState(0);
  const [searchBar, setSearchBar] = useState(SEARCH_BAR);
  // La recherche attend au-dessus de la liste : tirer un peu la découvre, tirer
  // plus met à jour. Sans conversation, il n'y a rien à chercher.
  const hiding = conversations.length > 0;
  // iOS réutilise d'anciennes listes et ignore souvent `contentOffset` : la
  // position est redonnée une fois la liste mesurée, tant qu'on n'y a pas touché.
  const touched = useRef(false);
  useEffect(() => { touched.current = false; }, [hiding]);
  const hideSearchBar = () => {
    if (hiding && listHeight > 0 && !touched.current) {
      listRef.current?.scrollToOffset({ offset: searchBar, animated: false });
    }
  };
  useEffect(hideSearchBar, [hiding, listHeight, searchBar]);

  const loadConversations = useCallback(async () => {
    try {
      setConversations(await withoutEmptyDeleted(await refreshConversations<Line>(user!.id)));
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
    getCachedConversations<Line>(user!.id)
      .then(withoutEmptyDeleted)
      .then(cached => setConversations(prev => (prev.length ? prev : cached)));
    catchUp.request();
    // Refresh the list on a new message, and whenever the socket or the app
    // comes back: what arrived meanwhile was never delivered live
    onNewMessage(() => { catchUp.request(); });
    onGroupEvent(() => { catchUp.request(); });
    onReconnect(() => { catchUp.request(); });
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') catchUp.request();
    });
    return () => {
      catchUp.stop();
      offNewMessage();
      offGroupEvent();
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

  // Étoiles et aperçus : après l'affichage de la liste, une conversation à la fois
  // (chaque historique est déchiffré au premier passage, puis gardé en mémoire).
  // Puis les messages arrivés entre-temps, qui restent non lus.
  useEffect(() => {
    let current = true;
    const read = async (c: Line) => {
      const history = await getHistory(c.conversation_id).catch(() => []);
      const waiting = await outbox.pending(c.conversation_id).catch(() => []);
      const last = waiting[waiting.length - 1];
      if (!c.group) return { score: affinityScore(history, user!.id), preview: previewOf(c, history, user!.id, last) };
      const nameOf = (id: string) => {
        const group = allGroups()[c.conversation_id];
        return group ? memberLabel(group, id, book) : '';
      };
      return {
        score: affinityScore(history.filter(m => m.sender_id !== NOTE), user!.id),
        preview: previewOfGroup(c, history, user!.id, nameOf, last),
      };
    };
    (async () => {
      const newScores: Record<string, number> = {};
      const newPreviews: Record<string, Preview> = {};
      for (const c of conversations) {
        const { score, preview } = await read(c);
        if (!current) return;
        newScores[c.conversation_id] = score;
        newPreviews[c.conversation_id] = preview;
      }
      // Remplacés, pas complétés : une conversation partie de la liste emporte les siens
      setScores(newScores);
      setPreviews(newPreviews);

      for (const c of conversations.filter(x => x.unread_count || (x.group && x.waiting_count))) {
        if (c.group) await receiveUnreadGroup(c, user!.id).catch(() => false);
        // Répondre demandait parfois d'avoir d'abord lu le contact (Double Ratchet)
        else if (await receiveUnread(c, user!.id).catch(() => false)) outbox.kick();
        if (!current) return;
        // Relu même sans nouveauté : une passe précédente a pu finir entre-temps
        const { score, preview } = await read(c);
        if (!current) return;
        setScores(prev => ({ ...prev, [c.conversation_id]: score }));
        setPreviews(prev => ({ ...prev, [c.conversation_id]: preview }));
      }
    })();
    return () => { current = false; };
  }, [conversations, user, book]);

  // Un message éphémère quitte aussi la liste, à l'heure dite
  useEffect(() => {
    const ends = Object.values(previews).flatMap(p => (p.until ? [new Date(p.until).getTime()] : []));
    if (ends.length === 0) return;
    const wait = Math.max(0, Math.min(...ends) - Date.now()) + 500;
    const timer = setTimeout(() => setConversations(list => [...list]), wait);
    return () => clearTimeout(timer);
  }, [previews]);

  // Les étoiles disent de qui l'on est proche : pas d'un groupe
  const stars = useMemo(() => starsFor(Object.fromEntries(
    conversations.filter(c => !c.group).map(c => [c.conversation_id, scores[c.conversation_id] ?? 0]))), [scores, conversations]);
  const sorted = useMemo(() => {
    if (sort === 'recent') return conversations;   // déjà trié par le serveur
    return [...conversations].sort((a, b) =>
      (scores[b.conversation_id] ?? 0) - (scores[a.conversation_id] ?? 0));
  }, [conversations, scores, sort]);

  // Contacts du carnet qui ont ROPE, sans conversation pour l'instant
  const toDiscover = useMemo(() => {
    const known = new Set(conversations.map(c => (c.group ? '' : c.contact_id)));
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

  const openSheet = () => {
    setSheet('choice');
    setSheetOpen(true);
  };
  const closeSheet = () => {
    attempt.current++;
    setAdding(false);
    setSheetOpen(false);
  };
  const { closeThen, onClosed } = useAfterSheet(closeSheet);

  const addByNumber = async (typed: string) => {
    if (!typed.trim()) return;
    const mine = ++attempt.current;
    setAdding(true);
    try {
      // « 0471 23 45 67 » suffit : l'indicatif est celui de l'utilisateur
      const phone = toE164(typed, await SecureStore.getItemAsync('state_owner_phone'));
      if (!phone) {
        Alert.alert('Numéro invalide', 'Vérifiez le numéro, par exemple +32 471 23 45 67.');
        return;
      }
      const conv = await findConversation(phone);
      if (mine === attempt.current) closeThen(() => onOpenConversation(conv, book));
    } catch (err: any) {
      if (mine !== attempt.current) return;
      if (isTransient(err)) Alert.alert('Erreur', err.message);
      else Alert.alert('Introuvable', 'Ce numéro n\'est pas inscrit sur ROPE.');
    } finally {
      if (mine === attempt.current) setAdding(false);
    }
  };

  const openMatch = async (match: PhonebookMatch) => {
    try {
      onOpenConversation(await findConversation(match.phone), book);
    } catch (err: any) {
      Alert.alert('Conversation impossible', err.message);
    }
  };

  const toggleMark = ({ conversation_id: id, marked_unread }: Line) => {
    setConversations(prev => prev.map(c =>
      (c.conversation_id === id ? { ...c, marked_unread: !marked_unread } : c)));
    markUnread(id, !marked_unread)
      .catch((err: any) => console.warn('[Liste] Marque non enregistrée :', err.message));
  };

  const labelOf = (item: Line) => {
    if (!item.group) return contactLabel(item, book);
    const group = groups[item.conversation_id];
    return group ? groupLabel(group, user!.id, book) : 'Groupe';
  };

  // ── Recherche dans tous les messages ──────────────────────────────────────
  const closeSearch = useCallback(() => setSearch(null), []);
  const lineOf = (m: AnyMessage) => conversations.find(c => c.conversation_id === m.convId);
  /** « Paul », « Paul · Vous », « Famille · Léa ». */
  const authorOf = (m: AnyMessage) => {
    const line = lineOf(m);
    if (!line) return '';
    const group = line.group && groups[m.convId];
    const who = m.sender_id === user!.id ? 'Vous' : group ? memberLabel(group, m.sender_id, book) : '';
    return who ? `${labelOf(line)} · ${who}` : labelOf(line);
  };
  const openFound = (m: AnyMessage, query: string) => {
    const line = lineOf(m);
    if (!line) return;
    Keyboard.dismiss();
    onOpenConversation(line, book, { id: m.id, query });
  };

  const renderItem = ({ item }: { item: Line }) => {
    const label = labelOf(item);
    const deleted = !item.group && item.contact_deleted;
    const count = item.unread_count ?? 0;
    const unread = count > 0 || item.marked_unread;
    return (
      <SwipeRow
        hint={item.marked_unread ? 'Lue' : 'Non lue'}
        enabled={count === 0}
        onSwipe={() => toggleMark(item)}
      >
        <TouchableOpacity
          style={[styles.item, unread && styles.itemUnread]}
          onPress={() => onOpenConversation(item, book)}
          accessibilityRole="button"
          accessibilityActions={count > 0 ? undefined
            : [{ name: 'mark', label: item.marked_unread ? 'Marquer comme lue' : 'Marquer comme non lue' }]}
          onAccessibilityAction={() => toggleMark(item)}
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {item.group ? '👥' : deleted ? '–' : label.replace(/^[+·]+/, '').charAt(0).toUpperCase()}
            </Text>
          </View>
          <View style={styles.itemContent}>
            <View style={styles.nameLine}>
              <Text style={[styles.itemName, unread && styles.itemNameUnread]} numberOfLines={1}>{label}</Text>
              {item.group && item.muted && <Text style={styles.muted} accessibilityLabel="En silencieux">🔕</Text>}
              <Stars count={stars[item.conversation_id] ?? 0} />
            </View>
            <Text style={[styles.itemPreview, unread && styles.itemPreviewUnread]} numberOfLines={1}>
              {deleted ? 'Historique conservé sur ce téléphone'
                : previews[item.conversation_id]?.text ?? ' '}
            </Text>
          </View>
          <View style={styles.itemEnd}>
            {item.last_message_at && (
              <Text style={styles.itemTime}>{shortDate(item.last_message_at)}</Text>
            )}
            {count > 0 && (
              <View style={styles.count}>
                <Text style={styles.countText} accessibilityLabel={unreadSpoken(count)}>
                  {unreadLabel(count)}
                </Text>
              </View>
            )}
            {count === 0 && item.marked_unread && (
              <View style={styles.mark} accessible accessibilityLabel="Marquée non lue" />
            )}
          </View>
        </TouchableOpacity>
      </SwipeRow>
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

      <View style={styles.list}>
        <FlatList
          key={hiding ? 'liste' : 'vide'}
          ref={listRef}
          data={sorted}
          extraData={[stars, previews, book, theme, groups]}
          keyExtractor={(item) => item.conversation_id}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          contentOffset={{ x: 0, y: hiding ? SEARCH_BAR : 0 }}
          onScrollBeginDrag={() => { touched.current = true; }}
          contentContainerStyle={[styles.listContent, hiding && { minHeight: (listHeight || window.height) + searchBar }]}
          onLayout={e => setListHeight(e.nativeEvent.layout.height)}
          onContentSizeChange={hideSearchBar}
          snapToOffsets={hiding ? [0, searchBar] : undefined}
          snapToStart={false}
          snapToEnd={false}
          ListHeaderComponent={conversations.length === 0 ? null : (
            <View>
              <View style={styles.searchBar} onLayout={e => setSearchBar(e.nativeEvent.layout.height)}>
                <TouchableOpacity
                  style={styles.search}
                  onPress={() => setSearch('')}
                  accessibilityRole="search"
                  accessibilityLabel="Rechercher dans tous les messages"
                >
                  <Text style={styles.searchText}>🔍  Rechercher dans tous les messages</Text>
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
          )}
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
                  : 'Touchez ＋ pour ajouter un contact par son numéro, ou synchronisez vos contacts depuis le menu ⋯.'}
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
        <TouchableOpacity
          style={styles.add}
          onPress={openSheet}
          accessibilityRole="button"
          accessibilityLabel="Ajouter un contact ou un groupe"
        >
          <View style={styles.plus} />
          <View style={[styles.plus, styles.plusUpright]} />
        </TouchableOpacity>
      </View>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom - 8, 4) }]}>
        <Text style={styles.footerText}>
          🔒 Chiffré de bout en bout · Hébergé dans l'UE
        </Text>
        {/* Liens légaux toujours visibles (Apple 5.1.1, Google Play) */}
        <View style={styles.footerLinks}>
          <TouchableOpacity
            style={styles.footerBtn}
            onPress={() => openLink(PRIVACY_URL)}
            accessibilityRole="link"
          >
            <Text style={styles.footerLink}>Confidentialité</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.footerBtn}
            onPress={() => openLink(TERMS_URL)}
            accessibilityRole="link"
          >
            <Text style={styles.footerLink}>Conditions d'utilisation</Text>
          </TouchableOpacity>
        </View>
      </View>

      <Sheet
        visible={sheetOpen}
        title={sheet === 'choice' ? 'Ajouter' : 'Ajouter un contact'}
        text={sheet === 'number' ? 'Cette personne doit déjà avoir un compte ROPE.' : undefined}
        onClose={closeSheet}
        onClosed={onClosed}
      >
        {sheet === 'choice' ? <>
          <SheetAction label="👤  Un contact, par son numéro" onPress={() => setSheet('number')} />
          <SheetAction label="👥  Un groupe" onPress={() => closeThen(() => onNewGroup(book))} />
        </> : (
          <SheetField
            label="Numéro de téléphone"
            placeholder="Numéro de téléphone"
            maxLength={30}
            keyboardType="phone-pad"
            action="Ajouter"
            busy={adding}
            onSave={addByNumber}
          />
        )}
      </Sheet>

      {search !== null && (
        <SearchEverywhere
          conversations={conversations}
          news={previews}
          authorOf={authorOf}
          initialQuery={search}
          onPick={openFound}
          onClose={closeSearch}
        />
      )}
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
  list: { flex: 1 },
  // Le dernier contact se lit en entier, au-dessus du bouton ＋
  listContent: { paddingBottom: ADD_BUTTON + 28 },
  add: {
    position: 'absolute', right: 16, bottom: 16, width: ADD_BUTTON, height: ADD_BUTTON, borderRadius: ADD_BUTTON / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: t.accentFill,
    elevation: 4, shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 3 },
  },
  plus: { position: 'absolute', width: 24, height: 3, borderRadius: 2, backgroundColor: t.onAccent },
  plusUpright: { transform: [{ rotate: '90deg' }] },
  searchBar: {
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  search: {
    minHeight: TOUCH, justifyContent: 'center', backgroundColor: t.surface,
    borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderColor: t.border,
  },
  searchText: { color: t.textFaint, fontSize: 16 },
  sortBar: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  sortBtn: {
    minHeight: TOUCH, paddingHorizontal: 16, borderRadius: TOUCH / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  sortBtnOn: { backgroundColor: t.avatar },
  sortText: { color: t.textSoft, fontSize: 15 },
  sortTextOn: { color: t.accent, fontSize: 15, fontWeight: '700' },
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
  muted: { fontSize: 13 },
  itemNameUnread: { fontWeight: '800' },
  itemPreview: { color: t.textFaint, fontSize: 14 },
  itemPreviewUnread: { color: t.textSoft },
  itemEnd: { alignItems: 'flex-end', gap: 5, marginLeft: 8 },
  itemTime: { color: t.textFaint, fontSize: 13 },
  count: {
    minWidth: 28, minHeight: 28, borderRadius: 14, paddingHorizontal: 8,
    alignItems: 'center', justifyContent: 'center', backgroundColor: t.border,
  },
  mark: { width: 14, height: 14, margin: 7, borderRadius: 7, backgroundColor: t.textFaint },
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
