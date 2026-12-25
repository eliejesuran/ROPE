const { Pool } = require('pg');
const logger = require('../services/logger');
const { databaseSsl } = require('../config/env');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // DATABASE_SSL=disable pour une base sur la même machine (réseau Docker
  // interne), sinon SSL vérifié en production. Voir config/env.js.
  ssl: databaseSsl(),
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

const SCHEMA = `
  -- Users identified by phone number only (GDPR minimisation)
  CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_hash TEXT UNIQUE NOT NULL,   -- bcrypt hash of E164 phone number
    phone_last4 TEXT NOT NULL,         -- last 4 digits, for display only
    display_name TEXT,                 -- optional, user-defined
    public_key TEXT NOT NULL,          -- AES key exchange public material
    created_at TIMESTAMPTZ DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ DEFAULT NOW(),
    deleted_at TIMESTAMPTZ            -- soft delete for GDPR right to erasure
  );

  -- OTP codes (short-lived)
  CREATE TABLE IF NOT EXISTS otp_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_hash TEXT NOT NULL,
    code_hash TEXT NOT NULL,           -- hashed OTP, never stored in clear
    expires_at TIMESTAMPTZ NOT NULL,
    used BOOLEAN DEFAULT FALSE,
    attempts INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
  );

  -- Conversations between two users
  CREATE TABLE IF NOT EXISTS conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    participant_a UUID REFERENCES users(id) ON DELETE CASCADE,
    participant_b UUID REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(participant_a, participant_b)
  );

  -- Messages: server stores only ciphertext, never plaintext
  CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id UUID REFERENCES users(id) ON DELETE SET NULL,
    ciphertext TEXT NOT NULL,          -- AES-256-GCM encrypted payload + auth tag (base64)
    iv TEXT NOT NULL,                  -- Initialisation vector (base64)
    sent_at TIMESTAMPTZ DEFAULT NOW(),
    delivered_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ            -- GDPR: soft delete, purged after 30 days
  );

  -- Device keys for X3DH (Sprint 2)
  CREATE TABLE IF NOT EXISTS device_keys (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    ik_pub TEXT NOT NULL,
    ik_signing_pub TEXT NOT NULL,
    spk_pub TEXT NOT NULL,
    spk_sig TEXT NOT NULL,
    spk_id INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  );

  -- One-time prekeys, consumed one per X3DH session
  CREATE TABLE IF NOT EXISTS one_time_prekeys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    key_id INTEGER NOT NULL,
    opk_pub TEXT NOT NULL,
    UNIQUE(user_id, key_id)
  );

  -- X3DH session init stored by the initiator for the responder to fetch
  CREATE TABLE IF NOT EXISTS x3dh_sessions (
    conversation_id UUID PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    initiator_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ik_pub TEXT NOT NULL,
    ek_pub TEXT NOT NULL,
    opk_id INTEGER
  );

  -- Double Ratchet header per message (Sprint 2)
  ALTER TABLE messages ADD COLUMN IF NOT EXISTS ratchet_header TEXT;

  -- Ephemeral messages (Sprint 3)
  ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

  -- Identifiant d'envoi tiré par l'app : un message renvoyé après une coupure
  -- est reconnu, et n'est pas enregistré deux fois. NULL = ancienne version.
  ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_id UUID;

  -- Qui a ajouté l'autre. Tant qu'aucun message n'est échangé, l'autre ne voit
  -- pas la conversation. NULL = les deux la voient (ajout mutuel, ou ancienne).
  ALTER TABLE conversations ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id) ON DELETE SET NULL;

  -- SPK rotation tracking (Sprint 3)
  ALTER TABLE device_keys ADD COLUMN IF NOT EXISTS spk_created_at TIMESTAMPTZ DEFAULT NOW();

  -- SPK rotation: the responder must know WHICH signed prekey the initiator
  -- used, otherwise a rotation between init and consumption breaks the session
  ALTER TABLE x3dh_sessions ADD COLUMN IF NOT EXISTS spk_id INTEGER;

  -- Suspension d'un compte abusif, décidée après signalement (deploy/reports.sh).
  -- NULL = compte actif. Voir services/suspension.js.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

  -- Session en cours. Le numéro est écrit dans le jeton : l'augmenter ferme
  -- toutes les sessions ouvertes. Jeton d'avant cette colonne : 0.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

  -- Push notification tokens (Sprint 3)
  CREATE TABLE IF NOT EXISTS device_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
    token TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  );

  -- Blocages : aucun message n'est acheminé dans un sens ou dans l'autre
  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id UUID REFERENCES users(id) ON DELETE CASCADE,
    blocked_id UUID REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
  );

  -- Signalements : pas de contenu de message (le serveur ne peut pas le lire).
  -- Traitement manuel par l'équipe. Auteur anonymisé à la suppression du compte.
  CREATE TABLE IF NOT EXISTS reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id UUID REFERENCES users(id) ON DELETE SET NULL,
    reported_id UUID REFERENCES users(id) ON DELETE SET NULL,
    conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    reason TEXT NOT NULL CHECK (reason IN ('harassment', 'spam', 'illegal', 'other')),
    details TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    handled_at TIMESTAMPTZ
  );

  -- Photos et messages vocaux, chiffrés par l'app avant l'envoi : le serveur n'a
  -- pas la clé. Effacés dès réception. Hors sauvegardes (deploy/backup.sh).
  -- « id » est tiré par l'app : un renvoi ne crée pas de deuxième copie.
  CREATE TABLE IF NOT EXISTS media (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id UUID REFERENCES messages(id) ON DELETE CASCADE,
    size INTEGER NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
  );
  -- Des octets chiffrés ne se compressent pas : inutile d'essayer
  ALTER TABLE media ALTER COLUMN data SET STORAGE EXTERNAL;

  -- Groupes (services/groups.js). Le serveur connaît les membres. Le nom du
  -- groupe et les descriptions voyagent chiffrés, comme les messages.
  -- « id » d'un groupe et d'un message : tirés par l'app, un renvoi est reconnu.
  CREATE TABLE IF NOT EXISTS groups (
    id UUID PRIMARY KEY,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_message_at TIMESTAMPTZ,
    version INTEGER NOT NULL DEFAULT 0          -- augmente à chaque changement de membre
  );
  CREATE TABLE IF NOT EXISTS group_members (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    muted BOOLEAN NOT NULL DEFAULT FALSE,      -- ni notification ni pastille
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (group_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS group_messages (
    id UUID PRIMARY KEY,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,                  -- vidé dès que tous l'ont reçu
    iv TEXT NOT NULL,
    silent BOOLEAN NOT NULL DEFAULT FALSE,     -- nom, descriptions : ni notification ni non lu
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ
  );
  -- Clé d'un message, chiffrée pour un membre. La ligne attend sa lecture : elle
  -- vaut « non lu », et disparaît une fois le message rangé sur son téléphone.
  CREATE TABLE IF NOT EXISTS group_envelopes (
    message_id UUID NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    recipient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_ik TEXT NOT NULL,                -- identité pour laquelle elle est chiffrée
    envelope TEXT NOT NULL,
    PRIMARY KEY (message_id, recipient_id)
  );

  -- Fichier envoyé dans un groupe : gardé tant qu'un membre ne l'a pas reçu
  ALTER TABLE media ALTER COLUMN conversation_id DROP NOT NULL;
  ALTER TABLE media ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES groups(id) ON DELETE CASCADE;
  ALTER TABLE media ADD COLUMN IF NOT EXISTS group_message_id UUID REFERENCES group_messages(id) ON DELETE CASCADE;
  CREATE TABLE IF NOT EXISTS media_waiting (
    media_id UUID NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (media_id, user_id)
  );

  -- L'app installée connaît les groupes (posé par GET /api/groups). Sans elle,
  -- on ne peut pas être ajouté : les messages resteraient invisibles.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS groups_ready BOOLEAN NOT NULL DEFAULT FALSE;

  -- Signalement d'un groupe, ou d'un membre dans un groupe
  ALTER TABLE reports ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES groups(id) ON DELETE SET NULL;

  -- Indexes
  CREATE INDEX IF NOT EXISTS idx_media_conversation ON media(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_media_message ON media(message_id);
  CREATE INDEX IF NOT EXISTS idx_media_owner ON media(owner_id);
  CREATE INDEX IF NOT EXISTS idx_media_expires ON media(expires_at);
  CREATE INDEX IF NOT EXISTS idx_media_group ON media(group_id);
  CREATE INDEX IF NOT EXISTS idx_media_group_message ON media(group_message_id);
  CREATE INDEX IF NOT EXISTS idx_media_waiting_user ON media_waiting(user_id);
  CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_group_messages_group ON group_messages(group_id, sent_at, id);
  CREATE INDEX IF NOT EXISTS idx_group_messages_sender ON group_messages(sender_id);
  CREATE INDEX IF NOT EXISTS idx_group_messages_expires ON group_messages(expires_at) WHERE expires_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_group_envelopes_recipient ON group_envelopes(recipient_id);
  CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);
  CREATE INDEX IF NOT EXISTS idx_reports_reported ON reports(reported_id);
  CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, sent_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id);
  CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(conversation_id)
    WHERE delivered_at IS NULL AND read_at IS NULL AND deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_codes(phone_hash, expires_at);
  CREATE INDEX IF NOT EXISTS idx_opk_user ON one_time_prekeys(user_id);
  CREATE INDEX IF NOT EXISTS idx_device_tokens_user ON device_tokens(user_id);
`;

async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(SCHEMA);
    logger.info('Database schema verified/created');
  } finally {
    client.release();
  }
}

module.exports = { pool, initDB };
