/** Motifs de signalement, d'un contact ou d'un groupe. */
import React from 'react';
import { Alert } from 'react-native';
import type { ReportReason } from '../services/api';
import { SheetAction } from './Sheet';

const REASONS: Array<{ value: ReportReason; label: string }> = [
  { value: 'harassment', label: 'Harcèlement ou menaces' },
  { value: 'spam', label: 'Spam ou arnaque' },
  { value: 'illegal', label: 'Contenu illégal' },
  { value: 'other', label: 'Autre' },
];

export const REPORT_HELP = 'Seul le motif est transmis. Le contenu de vos messages n\'est jamais envoyé au serveur.';

export function ReportReasons({ send, onDone }: {
  send: (reason: ReportReason) => Promise<unknown>; onDone: () => void;
}) {
  const report = async (reason: ReportReason) => {
    onDone();
    try {
      await send(reason);
      Alert.alert('Merci', 'Votre signalement a bien été envoyé. Notre équipe l\'examinera.');
    } catch (err: any) {
      Alert.alert('Échec', err.message);
    }
  };
  return <>{REASONS.map(r => <SheetAction key={r.value} label={r.label} onPress={() => report(r.value)} />)}</>;
}
