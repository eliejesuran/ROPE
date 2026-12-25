/** Recherche dans toutes les conversations, par-dessus la liste. */
import React, { useEffect, useMemo, useState } from 'react';
import { allMessages, type AnyMessage } from '../services/searchAll';
import { MessageSearch } from './MessageSearch';

interface Props {
  /** Vide tant que la liste n'est pas chargée. Une nouvelle liste relit les messages. */
  conversations: ReadonlyArray<{ conversation_id: string }>;
  /** Change quand un message vient d'être déchiffré par la liste. */
  news: unknown;
  authorOf: (message: AnyMessage) => string;
  initialQuery?: string;
  onPick: (message: AnyMessage, query: string) => void;
  onClose: () => void;
}

export function SearchEverywhere({ conversations, news, authorOf, initialQuery, onPick, onClose }: Props) {
  const [messages, setMessages] = useState<AnyMessage[] | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (conversations.length === 0) return;
    let current = true;
    allMessages(conversations.map(c => c.conversation_id)).then(all => { if (current) setMessages(all); });
    return () => { current = false; };
  }, [conversations, news]);

  // Un message éphémère quitte aussi les résultats
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 30000);
    return () => clearInterval(timer);
  }, []);
  const alive = useMemo(
    () => (messages ?? []).filter(m => !m.expires_at || new Date(m.expires_at).getTime() > Date.now()),
    [messages, tick],
  );

  return (
    <MessageSearch
      messages={alive}
      loading={messages === null}
      label="Rechercher dans tous les messages"
      initialQuery={initialQuery}
      authorOf={authorOf}
      onPick={onPick}
      onClose={onClose}
    />
  );
}
