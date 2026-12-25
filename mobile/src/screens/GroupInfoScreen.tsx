/** Un groupe et ses réglages : nom, membres, silencieux, photos, départ. */
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, Switch, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ContactPicker, makeContacts, useCandidates } from '../components/ContactPicker';
import { Page } from '../components/Page';
import { ReportReasons, REPORT_HELP } from '../components/ReportReasons';
import { Sheet, SheetAction, SheetField } from '../components/Sheet';
import { api } from '../services/api';
import type { ContactBook } from '../services/contactBook';
import { GROUP_NAME_MAX, TAG_MAX } from '../services/content';
import { groupLabel, personLabel, type Group, type Member } from '../services/groupStore';
import {
  addMembers, deleteGroup, GROUP_MAX, leaveGroup, removeMember, renameGroup, setAdmin, setAutoPhotos, setMuted, setMyTag,
} from '../services/groups';
import { makeStyles, useTheme, TOUCH } from '../services/theme';

interface Props {
  group: Group;
  selfId: string;
  book: ContactBook | null;
  onSearch: () => void;
  onAdd: () => void;
  onDeleted: () => void;
  onBack: () => void;
}

export default function GroupInfoScreen({ group, selfId, book, onSearch, onAdd, onDeleted, onBack }: Props) {
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [sheet, setSheet] = useState<'name' | 'tag' | 'member' | 'report'>('name');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [member, setMember] = useState<Member | null>(null);      // touché dans la liste, ou null : le groupe
  const [blocked, setBlocked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { id, left } = group;

  useEffect(() => { api.moderation.blockedIds().then(setBlocked).catch(() => {}); }, []);

  const open = (which: typeof sheet, who: Member | null = null) => {
    setSheet(which);
    setMember(who);
    setSheetOpen(true);
  };
  const label = (m: Member) => (m.id === selfId ? 'Vous' : personLabel(m.id, m, book));
  const tagOf = (m: Member) => group.tags[m.id]?.text;

  /** Une action à la fois ; le message du serveur dit ce qui n'a pas marché. */
  const run = async (title: string, action: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setSheetOpen(false);
    setBusy(true);
    try {
      await action();
      return true;
    } catch (err: any) {
      Alert.alert(title, err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const confirm = (title: string, text: string, action: string, onPress: () => void) => {
    setSheetOpen(false);
    Alert.alert(title, text, [{ text: 'Annuler', style: 'cancel' }, { text: action, style: 'destructive', onPress }]);
  };

  const members = useMemo(() => [...group.members].sort((a, b) =>
    Number(b.id === selfId) - Number(a.id === selfId) || Number(b.admin) - Number(a.admin)
    || label(a).localeCompare(label(b), 'fr')), [group.members, book]);

  const askRemove = (m: Member) => confirm(
    `Retirer ${label(m)} ?`, 'Cette personne ne recevra plus les messages du groupe. Elle garde ceux qu\'elle a déjà reçus.',
    'Retirer', () => run('Membre non retiré', () => removeMember(id, selfId, m.id)));

  const toggleBlock = (m: Member) => {
    if (blocked.includes(m.id)) {
      run('Échec', async () => { await api.moderation.unblock(m.id); setBlocked(b => b.filter(x => x !== m.id)); });
      return;
    }
    confirm(
      `Bloquer ${label(m)} ?`,
      'Vous ne recevrez plus ses messages, ni dans ce groupe ni ailleurs. Cette personne verra encore ce que vous écrivez ici.',
      'Bloquer', () => run('Échec', async () => { await api.moderation.block(m.id); setBlocked(b => [...b, m.id]); }));
  };

  const askLeave = () => {
    const alone = group.members.length === 1;
    const last = group.admin && !alone && !group.members.some(m => m.admin && m.id !== selfId);
    Alert.alert(
      'Quitter le groupe ?',
      `Vous n'y recevrez plus de messages.${last ? ' Le plus ancien membre deviendra administrateur.' : ''}${alone ? ' Vous en êtes le dernier membre : il disparaîtra.' : ''}`,
      [
        { text: 'Annuler', style: 'cancel' },
        { text: 'Quitter, garder l\'historique', onPress: () => { run('Échec', () => leaveGroup(id, selfId)); } },
        {
          text: 'Quitter et tout effacer', style: 'destructive',
          onPress: async () => {
            if (await run('Échec', async () => { await leaveGroup(id, selfId); await deleteGroup(id); })) onDeleted();
          },
        },
      ],
    );
  };

  const askDelete = () => confirm(
    'Supprimer la conversation ?', 'Les messages seront effacés de ce téléphone. Cette action est irréversible.',
    'Supprimer', async () => { if (await run('Échec', () => deleteGroup(id))) onDeleted(); });

  return (
    <Page title="Infos du groupe" onBack={onBack}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"        // sinon le clavier quitté à l'instant prend le premier toucher
      >
        <Row
          title={groupLabel(group, selfId, book)}
          text={left ? 'Vous ne faites plus partie de ce groupe' : group.admin ? 'Toucher pour changer le nom' : 'Nom choisi par un administrateur'}
          big
          onPress={group.admin ? () => open('name') : undefined}
        />
        {!left && (
          <Row
            title={tagOf({ id: selfId } as Member) || 'Ajouter ma description'}
            titleColor={tagOf({ id: selfId } as Member) ? theme.people[group.colors[selfId] ?? 0] : theme.accent}
            text="Votre description, visible par tout le groupe"
            onPress={() => open('tag')}
          />
        )}
        <Row title="Rechercher un message" onPress={onSearch} />

        {!left && <>
          <Text style={styles.section}>Réglages</Text>
          <Toggle
            title="Groupe en silencieux"
            text="Ni notification, ni pastille. Les messages arrivent toujours."
            value={group.muted}
            disabled={busy}
            onChange={on => run('Réglage non enregistré', () => setMuted(id, on))}
          />
          <Toggle
            title="Télécharger les photos"
            text={group.autoPhotos
              ? 'Elles arrivent toutes seules sur ce téléphone.'
              : 'Touchez une photo pour la télécharger, dans les 14 jours : elle est ensuite effacée du serveur.'}
            value={group.autoPhotos}
            onChange={on => { setAutoPhotos(id, on); }}
          />

          <Text style={styles.section}>{group.members.length} membre{group.members.length > 1 ? 's' : ''}</Text>
          {group.admin && group.members.length < GROUP_MAX && <Row title="＋ Ajouter des personnes" titleColor={theme.accent} onPress={onAdd} />}
          {members.map(m => (
            <Row
              key={m.id}
              title={label(m)}
              text={tagOf(m)}
              textColor={theme.people[group.colors[m.id] ?? 0]}
              end={[m.admin && 'Admin', blocked.includes(m.id) && 'Bloqué'].filter(Boolean).join(' · ')}
              onPress={m.id === selfId ? () => open('tag') : () => open('member', m)}
            />
          ))}
        </>}

        <Text style={styles.section}>{left ? 'Conversation' : 'Groupe'}</Text>
        {!left && <Row title="Signaler le groupe" onPress={() => open('report')} />}
        {left
          ? <Row title="Supprimer la conversation" titleColor={theme.danger} onPress={askDelete} />
          : <Row title="Quitter le groupe" titleColor={theme.danger} onPress={askLeave} />}
      </ScrollView>

      <Sheet
        visible={sheetOpen}
        title={sheet === 'name' ? 'Nom du groupe'
          : sheet === 'tag' ? 'Votre description'
          : sheet === 'report' ? `Signaler ${member ? label(member) : 'ce groupe'}`
          : member ? label(member) : ''}
        text={sheet === 'name' ? 'Visible par tous les membres. Notre serveur ne le connaît pas.'
          : sheet === 'tag' ? 'Affichée en couleur à côté de votre nom, pour ce groupe seulement. Laissez vide pour l\'enlever.'
          : sheet === 'report' ? REPORT_HELP
          : member ? tagOf(member) || undefined : undefined}
        onClose={() => setSheetOpen(false)}
      >
        {sheet === 'name' && (
          <SheetField
            label="Nom du groupe"
            initial={group.name ?? ''}
            maxLength={GROUP_NAME_MAX}
            onSave={text => run('Nom non enregistré', () => renameGroup(id, text))}
          />
        )}
        {sheet === 'tag' && (
          <SheetField
            label="Votre description"
            initial={group.tags[selfId]?.text ?? ''}
            placeholder="Trésorier, Papa de Léa…"
            maxLength={TAG_MAX}
            onSave={text => run('Description non enregistrée', () => setMyTag(id, selfId, text))}
          />
        )}
        {sheet === 'member' && member && <>
          {group.admin && (
            <SheetAction
              label={member.admin ? 'Retirer le rôle d\'administrateur' : 'Nommer administrateur'}
              onPress={() => run('Rôle non changé', () => setAdmin(id, selfId, member.id, !member.admin))}
            />
          )}
          <SheetAction label="Signaler" onPress={() => setSheet('report')} />
          <SheetAction
            label={blocked.includes(member.id) ? 'Débloquer' : 'Bloquer'}
            destructive={!blocked.includes(member.id)}
            onPress={() => toggleBlock(member)}
          />
          {group.admin && <SheetAction label="Retirer du groupe" destructive onPress={() => askRemove(member)} />}
        </>}
        {sheet === 'report' && (
          <ReportReasons
            send={reason => api.moderation.reportInGroup(id, reason, member?.id)}
            onDone={() => setSheetOpen(false)}
          />
        )}
      </Sheet>
    </Page>
  );
}

/** Ajouter des personnes à un groupe dont on est administrateur. */
export function AddMembersScreen({ group, selfId, book, onDone }: {
  group: Group; selfId: string; book: ContactBook | null; onDone: () => void;
}) {
  const present = useMemo(() => new Set(group.members.map(m => m.id)), [group.members]);
  const candidates = useCandidates(selfId, book, present);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const room = GROUP_MAX - group.members.length;

  const toggle = (who: string) => {
    if (busy) return;
    const next = new Set(chosen);
    if (!next.delete(who)) next.add(who);
    if (next.size > room) Alert.alert('Groupe complet', `Un groupe compte ${GROUP_MAX} personnes au plus.`);
    else setChosen(next);
  };

  const add = async () => {
    setBusy(true);
    try {
      const people = candidates.filter(c => chosen.has(c.id));
      await makeContacts(people);
      await addMembers(group.id, selfId, people.map(c => c.id));
      onDone();
    } catch (err: any) {
      Alert.alert('Personne n\'a été ajouté', err.message);
      setBusy(false);
    }
  };

  return (
    <Page
      title="Ajouter des personnes"
      onBack={onDone}
      action={{ label: chosen.size ? `Ajouter (${chosen.size})` : 'Ajouter', onPress: add, disabled: chosen.size === 0, busy }}
    >
      <ContactPicker
        candidates={candidates}
        chosen={chosen}
        onToggle={toggle}
        empty="Tous vos contacts sont déjà dans ce groupe."
      />
    </Page>
  );
}

function Row({ title, titleColor, text, textColor, end, big, onPress }: {
  title: string; titleColor?: string; text?: string; textColor?: string; end?: string; big?: boolean; onPress?: () => void;
}) {
  const styles = useStyles();
  return (
    <TouchableOpacity
      style={styles.row}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
    >
      <View style={styles.rowText}>
        <Text style={[styles.title, big && styles.big, titleColor ? { color: titleColor } : null]}>{title}</Text>
        {!!text && <Text style={[styles.sub, textColor ? { color: textColor } : null]}>{text}</Text>}
      </View>
      {!!end && <Text style={styles.end}>{end}</Text>}
    </TouchableOpacity>
  );
}

function Toggle({ title, text, value, disabled, onChange }: {
  title: string; text: string; value: boolean; disabled?: boolean; onChange: (on: boolean) => void;
}) {
  const styles = useStyles();
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.sub}>{text}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ true: theme.accentFill, false: theme.border }}
        accessibilityLabel={title}
        accessibilityHint={text}
      />
    </View>
  );
}

const useStyles = makeStyles(t => ({
  content: { paddingTop: 8 },
  section: {
    color: t.textSoft, fontSize: 13, fontWeight: '600', textTransform: 'uppercase',
    letterSpacing: 0.8, paddingHorizontal: 20, paddingTop: 24, paddingBottom: 6,
  },
  row: {
    minHeight: TOUCH + 8, flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 20, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.line,
  },
  rowText: { flex: 1, gap: 2 },
  title: { color: t.text, fontSize: 17 },
  big: { fontSize: 22, fontWeight: '700' },
  sub: { color: t.textSoft, fontSize: 13, lineHeight: 18 },
  end: { color: t.textFaint, fontSize: 13 },
}));
