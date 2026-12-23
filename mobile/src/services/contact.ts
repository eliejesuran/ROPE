/** Nom affiché d'un contact. Le serveur anonymise un compte supprimé (« **** »). */
export function contactLabel(c: {
  display_name: string | null;
  phone_last4: string;
  contact_deleted?: boolean;
}): string {
  if (c.contact_deleted) return 'Compte supprimé';
  return c.display_name || `+·······${c.phone_last4}`;
}
