// Groupes : membres, administrateurs, messages.
//
// Un message est chiffré une fois, et sa clé l'est pour chaque membre (une
// « enveloppe » par personne). Le serveur sait qui fait partie du groupe, mais
// ne lit ni les messages, ni le nom du groupe, ni les descriptions.
//
// Rien n'est gardé après usage : l'enveloppe part quand son destinataire a rangé
// le message, et le contenu quand il n'y a plus d'enveloppe.
const { pool } = require('../models/db');
const { UserError } = require('./validate');

const GROUP_MAX_MEMBERS = 30;
const GROUPS_MAX_PER_USER = 100;
const PAGE = 50;
const CONSUMED_KEEP_DAYS = 30;      // le temps de reconnaître un renvoi
const PENDING_KEEP_DAYS = 90;       // jamais reçu : membre absent

const ACTIVE = 'u.deleted_at IS NULL AND u.suspended_at IS NULL';
const NOT_MEMBER = 'Vous ne faites plus partie de ce groupe.';
const CHANGED = 'Le groupe a changé';
const ADMIN_ONLY = 'Seul un administrateur du groupe peut faire cela.';

/** Une seule modification de groupe à la fois, et aucune pendant un envoi. */
async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Verrouille le groupe et vérifie que `userId` en est membre. Rend sa place, et la version du groupe. */
async function enter(client, groupId, userId, { admin = false } = {}) {
  const { rows: [group] } = await client.query('SELECT version FROM groups WHERE id = $1 FOR UPDATE', [groupId]);
  const { rows: [me] } = await client.query(
    'SELECT is_admin FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
  if (!me) throw new UserError(NOT_MEMBER, 403);
  if (admin && !me.is_admin) throw new UserError(ADMIN_ONLY, 403);
  return { ...me, version: group.version };
}

// ── Lecture ─────────────────────────────────────────────────────────────────

/** Groupes de `userId`, ou seulement `groupId`. Les comptes suspendus n'y figurent pas. */
async function listGroups(userId, groupId = null) {
  const { rows } = await pool.query(
    `SELECT g.id, g.created_at, g.version, me.is_admin, me.muted, me.joined_at,
            GREATEST(g.last_message_at, me.joined_at) AS last_message_at,
            (SELECT COUNT(*)::int FROM group_envelopes e JOIN group_messages m ON m.id = e.message_id
             WHERE e.recipient_id = $1 AND m.group_id = g.id AND NOT m.silent
               AND (m.expires_at IS NULL OR m.expires_at > NOW())) AS unread_count,
            (SELECT COUNT(*)::int FROM group_envelopes e JOIN group_messages m ON m.id = e.message_id
             WHERE e.recipient_id = $1 AND m.group_id = g.id
               AND (m.expires_at IS NULL OR m.expires_at > NOW())) AS waiting_count,
            (SELECT json_agg(json_build_object(
                      'id', u.id, 'display_name', u.display_name, 'phone_last4', u.phone_last4,
                      'is_admin', gm.is_admin, 'joined_at', gm.joined_at, 'ik_pub', k.ik_pub)
                    ORDER BY gm.joined_at, u.id)
             FROM group_members gm JOIN users u ON u.id = gm.user_id LEFT JOIN device_keys k ON k.user_id = u.id
             WHERE gm.group_id = g.id AND ${ACTIVE}) AS members
     FROM group_members me JOIN groups g ON g.id = me.group_id
     WHERE me.user_id = $1 AND ($2::uuid IS NULL OR g.id = $2)
     ORDER BY GREATEST(g.last_message_at, me.joined_at) DESC`,
    [userId, groupId]
  );
  return rows;
}

async function getGroup(userId, groupId) {
  const [group] = await listGroups(userId, groupId);
  if (!group) throw new UserError(NOT_MEMBER, 403);
  return group;
}

async function memberIds(groupId) {
  const { rows } = await pool.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
  return rows.map((r) => r.user_id);
}

async function groupIdsOf(userId) {
  const { rows } = await pool.query('SELECT group_id FROM group_members WHERE user_id = $1', [userId]);
  return rows.map((r) => r.group_id);
}

async function isMember(groupId, userId) {
  const { rows } = await pool.query(
    'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
  return rows.length > 0;
}

/** Membre, ou parti après avoir écrit récemment : on peut encore le signaler. */
async function wasThere(groupId, userId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2
     UNION ALL SELECT 1 FROM group_messages WHERE group_id = $1 AND sender_id = $2 LIMIT 1`, [groupId, userId]);
  return rows.length > 0;
}

async function shareGroup(a, b) {
  const { rows } = await pool.query(
    `SELECT 1 FROM group_members x JOIN group_members y USING (group_id)
     WHERE x.user_id = $1 AND y.user_id = $2 LIMIT 1`, [a, b]);
  return rows.length > 0;
}

/**
 * L'app de `userId` connaît les groupes. Avant cela, on peut l'ajouter : ses
 * messages l'attendent, mais sans notification ni pastille, que son app
 * d'avant ne saurait ni ouvrir ni effacer.
 */
async function markReady(userId) {
  await pool.query('UPDATE users SET groups_ready = TRUE WHERE id = $1 AND NOT groups_ready', [userId]);
}

// ── Membres ─────────────────────────────────────────────────────────────────

/**
 * On n'ajoute que ses contacts, et personne qui nous a bloqué. Un blocage et un
 * compte suspendu donnent la même réponse : rien ne les trahit.
 */
async function checkInvited(client, inviterId, ids) {
  const { rows } = await client.query(
    `SELECT COALESCE(u.display_name, '…' || u.phone_last4) AS name,
            (u.suspended_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM blocks b
                             WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
                                OR (b.blocker_id = u.id AND b.blocked_id = $1))
             AND (SELECT COUNT(*) FROM group_members gm WHERE gm.user_id = u.id) < $3) AS reachable
     FROM conversations c JOIN users u
       ON u.id = CASE WHEN c.participant_a = $1 THEN c.participant_b ELSE c.participant_a END
     WHERE (c.participant_a = $1 OR c.participant_b = $1) AND u.id = ANY($2) AND u.deleted_at IS NULL`,
    [inviterId, ids, GROUPS_MAX_PER_USER]
  );
  if (rows.length !== ids.length) throw new UserError('Une de ces personnes n\'est pas dans vos contacts ROPE.', 403);
  const refused = rows.filter((u) => !u.reachable).map((u) => u.name);
  if (refused.length) throw new UserError(`Impossible d'ajouter ${refused.join(', ')} à un groupe.`, 403);
}

async function insertMembers(client, groupId, ids) {
  await client.query(
    `INSERT INTO group_members (group_id, user_id) SELECT $1, unnest($2::uuid[])
     ON CONFLICT DO NOTHING`, [groupId, ids]);
  await bump(client, groupId);
}

/** Les membres ont changé : l'app écarte une réponse plus ancienne, arrivée en retard. */
const bump = (client, groupId) => client.query('UPDATE groups SET version = version + 1 WHERE id = $1', [groupId]);

/** Crée le groupe. Redemandé après une réponse perdue : le même groupe est rendu. */
async function createGroup(userId, groupId, invited) {
  return transaction(async (client) => {
    const { rows: [mine] } = await client.query(
      'SELECT COUNT(*)::int AS n FROM group_members WHERE user_id = $1', [userId]);
    if (mine.n >= GROUPS_MAX_PER_USER) throw new UserError(`Vous faites déjà partie de ${GROUPS_MAX_PER_USER} groupes.`, 403);
    const { rowCount } = await client.query(
      'INSERT INTO groups (id, created_by) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [groupId, userId]);
    if (!rowCount) {
      await enter(client, groupId, userId);
      return { created: false };
    }
    await checkInvited(client, userId, invited);
    await client.query(
      'INSERT INTO group_members (group_id, user_id, is_admin) VALUES ($1, $2, TRUE)', [groupId, userId]);
    await insertMembers(client, groupId, invited);
    return { created: true };
  });
}

async function addMembers(userId, groupId, ids) {
  return transaction(async (client) => {
    await enter(client, groupId, userId, { admin: true });
    const { rows } = await client.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
    const present = new Set(rows.map((r) => r.user_id));
    const added = ids.filter((id) => !present.has(id));
    if (present.size + added.length > GROUP_MAX_MEMBERS) {
      throw new UserError(`Un groupe compte ${GROUP_MAX_MEMBERS} personnes au plus.`, 409);
    }
    if (added.length) await checkInvited(client, userId, added);
    await insertMembers(client, groupId, added);
    return added;
  });
}

/** Sans administrateur, le plus ancien membre dont l'app est à jour le devient. Sans membre, le groupe disparaît. */
async function repair(client, groupId) {
  await client.query(
    `UPDATE group_members SET is_admin = TRUE
     WHERE group_id = $1
       AND user_id = (SELECT gm.user_id FROM group_members gm JOIN users u ON u.id = gm.user_id
                      WHERE gm.group_id = $1 AND ${ACTIVE}
                      ORDER BY u.groups_ready DESC, gm.joined_at, gm.user_id LIMIT 1)
       AND NOT EXISTS (SELECT 1 FROM group_members gm JOIN users u ON u.id = gm.user_id
                       WHERE gm.group_id = $1 AND gm.is_admin AND ${ACTIVE})`, [groupId]);
  await client.query(
    'DELETE FROM groups g WHERE g.id = $1 AND NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = $1)', [groupId]);
}

/** Ce que tous ont reçu quitte le serveur : contenu des messages, puis fichiers. */
async function dropConsumed(client, where, params) {
  await client.query(
    `UPDATE group_messages m SET ciphertext = '', iv = ''
     WHERE ${where} AND m.ciphertext <> ''
       AND NOT EXISTS (SELECT 1 FROM group_envelopes e WHERE e.message_id = m.id)`, params);
  await client.query(
    `DELETE FROM media f USING group_messages m
     WHERE f.group_message_id = m.id AND ${where}
       AND NOT EXISTS (SELECT 1 FROM media_waiting w WHERE w.media_id = f.id)`, params);
}

/** Retire un membre, avec tout ce qui l'attendait encore. */
async function removeFrom(client, groupId, userId) {
  await client.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
  await client.query(
    `DELETE FROM group_envelopes e USING group_messages m
     WHERE e.message_id = m.id AND m.group_id = $1 AND e.recipient_id = $2`, [groupId, userId]);
  await client.query(
    `DELETE FROM media_waiting w USING media f
     WHERE w.media_id = f.id AND f.group_id = $1 AND w.user_id = $2`, [groupId, userId]);
  await dropConsumed(client, 'm.group_id = $1', [groupId]);
  await repair(client, groupId);
  await bump(client, groupId);
}

/** `targetId` peut être soi-même : quitter le groupe est ouvert à tous. */
async function removeMember(userId, groupId, targetId) {
  await transaction(async (client) => {
    await enter(client, groupId, userId, { admin: targetId !== userId });
    await removeFrom(client, groupId, targetId);
  });
}

async function setAdmin(userId, groupId, targetId, isAdmin) {
  await transaction(async (client) => {
    await enter(client, groupId, userId, { admin: true });
    if (!isAdmin) {
      const { rows } = await client.query(
        `SELECT 1 FROM group_members gm JOIN users u ON u.id = gm.user_id
         WHERE gm.group_id = $1 AND gm.user_id <> $2 AND gm.is_admin AND ${ACTIVE}`, [groupId, targetId]);
      if (!rows.length) throw new UserError('Nommez d\'abord un autre administrateur.', 409);
    }
    const { rowCount } = await client.query(
      'UPDATE group_members SET is_admin = $3 WHERE group_id = $1 AND user_id = $2', [groupId, targetId, isAdmin]);
    if (!rowCount) throw new UserError('Cette personne ne fait plus partie du groupe.', 404);
    await bump(client, groupId);
  });
}

async function setMuted(userId, groupId, muted) {
  const { rowCount } = await pool.query(
    'UPDATE group_members SET muted = $3 WHERE group_id = $1 AND user_id = $2', [groupId, userId, muted]);
  if (!rowCount) throw new UserError(NOT_MEMBER, 403);
}

/** Compte supprimé : il quitte ses groupes, et ce qu'il y a écrit est effacé. Rend ces groupes. */
async function forgetUser(client, userId) {
  await client.query('DELETE FROM group_messages WHERE sender_id = $1', [userId]);
  await client.query('DELETE FROM media WHERE owner_id = $1 AND group_id IS NOT NULL', [userId]);
  const { rows } = await client.query('SELECT group_id FROM group_members WHERE user_id = $1 ORDER BY group_id', [userId]);
  for (const { group_id: id } of rows) {
    await client.query('SELECT 1 FROM groups WHERE id = $1 FOR UPDATE', [id]);
    await removeFrom(client, id, userId);
  }
  return rows.map((r) => r.group_id);
}

/** Nouveau téléphone : ce qui était chiffré pour l'ancien n'est plus lisible. */
async function forgetPending(userId, currentIk) {
  const { rows } = await pool.query(
    'DELETE FROM group_envelopes WHERE recipient_id = $1 AND recipient_ik <> $2 RETURNING message_id',
    [userId, currentIk]);
  if (!rows.length) return;
  const ids = rows.map((r) => r.message_id);
  await pool.query(
    'DELETE FROM media_waiting w USING media f WHERE w.media_id = f.id AND w.user_id = $1 AND f.group_message_id = ANY($2)',
    [userId, ids]);
  await dropConsumed(pool, 'm.id = ANY($1)', [ids]);
}

// ── Messages ────────────────────────────────────────────────────────────────

/** Message déjà enregistré sous cet identifiant, ou undefined. */
async function findSent(client, id) {
  const { rows } = await client.query(
    'SELECT id, group_id, sender_id, sent_at, expires_at FROM group_messages WHERE id = $1', [id]);
  return rows[0];
}

/**
 * Enregistre un message et une enveloppe par membre. Il doit y en avoir une pour
 * chacun, chiffrée pour son identité actuelle : sinon 409, et l'app recommence
 * avec la bonne liste. Un membre retiré entre-temps est simplement oublié.
 *
 * Qui a bloqué l'expéditeur ne reçoit pas le message, sans que cela se voie.
 */
async function storeMessage(senderId, groupId, { id, version, ciphertext, iv, envelopes, silent, expiresIn, mediaId }) {
  return transaction(async (client) => {
    // Avant de vérifier la place de chacun : un message déjà parti n'est pas « refusé »
    const existing = await findSent(client, id);
    if (existing) {
      if (existing.sender_id !== senderId || existing.group_id !== groupId) {
        throw new UserError('Identifiant invalide');
      }
      return { message: existing, recipients: [], repeated: true };
    }
    // Parti puis revenu, un membre a la même identité mais plus ses anciennes sessions :
    // seule la version dit que le message a été chiffré pour un groupe dépassé
    const { version: current } = await enter(client, groupId, senderId);
    if (version !== current) throw new UserError(CHANGED, 409);

    const { rows: others } = await client.query(
      `SELECT u.id, k.ik_pub, (gm.muted OR NOT u.groups_ready) AS quiet,
              EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = u.id AND b.blocked_id = $2) AS blocks_sender
       FROM group_members gm JOIN users u ON u.id = gm.user_id JOIN device_keys k ON k.user_id = u.id
       WHERE gm.group_id = $1 AND gm.user_id <> $2 AND ${ACTIVE}`,
      [groupId, senderId]);
    const given = new Map(envelopes.map((e) => [e.to, e]));
    if (others.some((u) => given.get(u.id)?.ik !== u.ik_pub)) throw new UserError(CHANGED, 409);

    if (mediaId) {
      const { rows } = await client.query(
        `SELECT 1 FROM media WHERE id = $1 AND owner_id = $2 AND group_id = $3 AND expires_at > NOW()`,
        [mediaId, senderId, groupId]);
      if (!rows.length) throw new UserError('Fichier à renvoyer', 410);
    }

    const recipients = others.filter((u) => !u.blocks_sender);
    const { rows: [message] } = await client.query(
      // L'heure réelle, sous le verrou du groupe : l'ordre des dates est celui des envois
      `INSERT INTO group_messages (id, group_id, sender_id, ciphertext, iv, silent, sent_at, expires_at)
       SELECT $1, $2, $3, $4, $5, $6, t, t + make_interval(secs => $7::double precision)
       FROM clock_timestamp() AS t
       RETURNING id, sent_at, expires_at`,
      [id, groupId, senderId, recipients.length ? ciphertext : '', recipients.length ? iv : '', silent, expiresIn]);
    if (recipients.length) {
      await client.query(
        `INSERT INTO group_envelopes (message_id, recipient_id, recipient_ik, envelope)
         SELECT $1, * FROM unnest($2::uuid[], $3::text[], $4::text[])`,
        [id, recipients.map((u) => u.id), recipients.map((u) => u.ik_pub), recipients.map((u) => given.get(u.id).data)]);
    }
    if (!silent) await client.query('UPDATE groups SET last_message_at = $2 WHERE id = $1', [groupId, message.sent_at]);
    if (mediaId) await attachMedia(client, mediaId, message, recipients);
    return {
      message,
      recipients: recipients.map((u) => ({ id: u.id, quiet: u.quiet, envelope: given.get(u.id).data })),
      repeated: false,
    };
  });
}

const MEDIA_KEEP_DAYS = 14;         // un membre absent, ou qui ne télécharge pas les photos

async function attachMedia(client, mediaId, message, recipients) {
  if (!recipients.length) {
    await client.query('DELETE FROM media WHERE id = $1', [mediaId]);
    return;
  }
  await client.query(
    `UPDATE media SET group_message_id = $2,
       expires_at = LEAST(created_at + make_interval(days => $4), $3::timestamptz)
     WHERE id = $1`, [mediaId, message.id, message.expires_at, MEDIA_KEEP_DAYS]);
  await client.query(
    'INSERT INTO media_waiting (media_id, user_id) SELECT $1, unnest($2::uuid[])', [mediaId, recipients.map((u) => u.id)]);
}

/** Messages qui attendent `userId`, du plus ancien au plus récent. Ne les marque pas lus. */
async function pendingMessages(userId, groupId, after = null) {
  const { rows } = await pool.query(
    `SELECT m.id, m.sender_id, m.ciphertext, m.iv, m.silent, m.sent_at, m.expires_at, e.envelope
     FROM group_envelopes e JOIN group_messages m ON m.id = e.message_id
     WHERE e.recipient_id = $1 AND m.group_id = $2
       AND (m.expires_at IS NULL OR m.expires_at > NOW())
       AND ($3::uuid IS NULL OR (m.sent_at, m.id) > (SELECT sent_at, id FROM group_messages WHERE id = $3))
     ORDER BY m.sent_at, m.id LIMIT ${PAGE}`,
    [userId, groupId, after]);
  return rows;
}

/** Rangés sur le téléphone de `userId`, et lus : le serveur n'en a plus besoin pour lui. */
async function markRead(userId, groupId, ids) {
  const { rows } = await pool.query(
    `DELETE FROM group_envelopes e USING group_messages m
     WHERE e.message_id = m.id AND m.group_id = $2 AND e.recipient_id = $1 AND e.message_id = ANY($3)
     RETURNING e.message_id`,
    [userId, groupId, ids]);
  if (rows.length) await dropConsumed(pool, 'm.id = ANY($1)', [rows.map((r) => r.message_id)]);
}

/** Non lus de tous ses groupes, sauf ceux qu'il a mis en silencieux : la pastille. Rien si son app ignore les groupes. */
async function countUnreadInGroups(userId) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n
     FROM group_envelopes e JOIN group_messages m ON m.id = e.message_id
     JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = e.recipient_id
     JOIN users u ON u.id = e.recipient_id
     WHERE e.recipient_id = $1 AND NOT m.silent AND NOT gm.muted AND u.groups_ready
       AND (m.expires_at IS NULL OR m.expires_at > NOW())`, [userId]);
  return rows[0].n;
}

// ── Entretien (cron.js) ─────────────────────────────────────────────────────

/** Messages éphémères expirés, reçus par tous depuis un mois, ou jamais réclamés. */
async function purgeGroupMessages() {
  await pool.query(
    'DELETE FROM group_envelopes e USING group_messages m WHERE e.message_id = m.id AND m.expires_at < NOW()');
  await pool.query(
    `UPDATE group_messages SET ciphertext = '', iv = '' WHERE expires_at < NOW() AND ciphertext <> ''`);
  // L'un lit pendant que l'autre est retiré : chacun voit encore l'enveloppe de l'autre
  await dropConsumed(pool, 'TRUE', []);
  const { rowCount } = await pool.query(
    `DELETE FROM group_messages
     WHERE sent_at < NOW() - make_interval(days => CASE WHEN ciphertext = '' THEN $1::int ELSE $2::int END)`,
    [CONSUMED_KEEP_DAYS, PENDING_KEEP_DAYS]);
  return rowCount;
}

/** Seul administrateur suspendu : le groupe ne reste pas sans personne pour le gérer. */
async function repairGroups() {
  const { rows } = await pool.query(
    `SELECT g.id FROM groups g
     WHERE NOT EXISTS (SELECT 1 FROM group_members gm JOIN users u ON u.id = gm.user_id
                       WHERE gm.group_id = g.id AND gm.is_admin AND ${ACTIVE})`);
  for (const { id } of rows) {
    await transaction(async (client) => {
      await repair(client, id);
      await bump(client, id);
    });
  }
  return 0;
}

module.exports = {
  GROUP_MAX_MEMBERS, GROUPS_MAX_PER_USER, PAGE, NOT_MEMBER,
  listGroups, getGroup, memberIds, groupIdsOf, isMember, wasThere, shareGroup, markReady,
  createGroup, addMembers, removeMember, setAdmin, setMuted, forgetUser, forgetPending,
  storeMessage, findSent, pendingMessages, markRead, countUnreadInGroups,
  purgeGroupMessages, repairGroups,
};
