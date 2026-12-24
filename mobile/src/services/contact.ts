import type { ContactBook } from './contactBook';

interface ContactIdentity {
  contact_id?: string;
  display_name: string | null;
  phone_last4: string;
  contact_deleted?: boolean;
}

/** Nom d'origine : celui du carnet d'adresses, sinon celui que le contact se donne. */
export function originalName(c: ContactIdentity, book?: ContactBook | null): string {
  const match = book?.matches.find(m => m.id === c.contact_id);
  return match?.name || c.display_name || `+·······${c.phone_last4}`;
}

/**
 * Nom affiché d'un contact. Celui que l'utilisateur lui a donné passe devant,
 * même après la suppression du compte (que le serveur anonymise en « **** »).
 */
export function contactLabel(c: ContactIdentity, book?: ContactBook | null): string {
  const nickname = c.contact_id ? book?.nicknames[c.contact_id] : undefined;
  if (c.contact_deleted) return nickname ? `${nickname} (compte supprimé)` : 'Compte supprimé';
  return nickname || originalName(c, book);
}
