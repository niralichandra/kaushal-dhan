/**
 * Ordered schema migrations. Each entry runs once; progress is tracked in `PRAGMA user_version`.
 * Never edit a shipped migration — append a new one. SQL is kept close to standard so the schema can be
 * ported to PostgreSQL later (see PROJECT_AUDIT.md §5).
 */
export const migrations: string[] = [
  /* 1 — initial schema */ `
  CREATE TABLE users (
    id                TEXT PRIMARY KEY,
    email             TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash     TEXT NOT NULL,
    email_verified_at TEXT,
    role              TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
    status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
    created_at        TEXT NOT NULL
  );

  CREATE TABLE profiles (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    bio          TEXT NOT NULL DEFAULT '',
    location     TEXT NOT NULL DEFAULT '',
    avatar_url   TEXT,
    updated_at   TEXT NOT NULL
  );

  CREATE TABLE skills (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
  );

  CREATE TABLE user_skills (
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill_id INTEGER NOT NULL REFERENCES skills(id),
    level    TEXT NOT NULL CHECK (level IN ('BEGINNER', 'INTERMEDIATE', 'EXPERT')),
    PRIMARY KEY (user_id, skill_id)
  );

  CREATE TABLE sessions (
    id_hash    TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL CHECK (purpose IN ('VERIFY', 'RESET')),
    expires_at TEXT NOT NULL,
    used_at    TEXT
  );

  CREATE TABLE wallets (
    address   TEXT PRIMARY KEY,               -- EIP-55 checksummed
    user_id   TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    linked_at TEXT NOT NULL
  );

  CREATE TABLE wallet_challenges (
    nonce      TEXT PRIMARY KEY,
    address    TEXT NOT NULL,
    purpose    TEXT NOT NULL CHECK (purpose IN ('LINK', 'LOGIN')),
    message    TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at    TEXT
  );

  CREATE TABLE categories (
    id   INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL
  );

  CREATE TABLE listings (
    id            TEXT PRIMARY KEY,
    provider_id   TEXT NOT NULL REFERENCES users(id),
    category_id   INTEGER NOT NULL REFERENCES categories(id),
    title         TEXT NOT NULL,
    description   TEXT NOT NULL,
    price_ksc     INTEGER NOT NULL CHECK (price_ksc > 0),
    delivery_days INTEGER NOT NULL CHECK (delivery_days > 0),
    status        TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'ARCHIVED')),
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX listings_provider ON listings(provider_id);
  CREATE INDEX listings_category_status ON listings(category_id, status);

  -- Double-entry credit ledger (IMPLEMENTATION_PLAN.md §2).
  CREATE TABLE ledger_accounts (
    id      TEXT PRIMARY KEY,
    kind    TEXT NOT NULL CHECK (kind IN ('USER', 'ESCROW', 'ISSUANCE')),
    user_id TEXT UNIQUE REFERENCES users(id),
    balance INTEGER NOT NULL DEFAULT 0,
    CHECK (kind = 'ISSUANCE' OR balance >= 0),           -- overdraft is impossible
    CHECK ((kind = 'USER') = (user_id IS NOT NULL))
  );

  CREATE TABLE credit_transactions (
    id              TEXT PRIMARY KEY,
    type            TEXT NOT NULL CHECK (type IN
                      ('ISSUANCE_STARTER', 'ISSUANCE_ADMIN', 'ESCROW_RESERVE', 'ESCROW_RELEASE', 'ESCROW_REFUND')),
    from_account    TEXT NOT NULL REFERENCES ledger_accounts(id),
    to_account      TEXT NOT NULL REFERENCES ledger_accounts(id),
    amount          INTEGER NOT NULL CHECK (amount > 0),
    task_id         TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    reason          TEXT,
    created_by      TEXT REFERENCES users(id),
    created_at      TEXT NOT NULL,
    CHECK (from_account <> to_account)
  );
  CREATE INDEX credit_tx_from ON credit_transactions(from_account);
  CREATE INDEX credit_tx_to ON credit_transactions(to_account);

  CREATE TABLE tasks (
    id              TEXT PRIMARY KEY,
    listing_id      TEXT NOT NULL REFERENCES listings(id),
    client_id       TEXT NOT NULL REFERENCES users(id),
    provider_id     TEXT NOT NULL REFERENCES users(id),
    title           TEXT NOT NULL,
    scope           TEXT NOT NULL,
    requirements    TEXT NOT NULL DEFAULT '',
    price_ksc       INTEGER NOT NULL CHECK (price_ksc > 0),
    status          TEXT NOT NULL CHECK (status IN ('REQUESTED', 'ACCEPTED', 'IN_PROGRESS', 'SUBMITTED',
                      'COMPLETED', 'REJECTED', 'CANCELLED', 'DISPUTED')),
    idempotency_key TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    CHECK (client_id <> provider_id),
    UNIQUE (client_id, idempotency_key)
  );
  CREATE INDEX tasks_client ON tasks(client_id, status);
  CREATE INDEX tasks_provider ON tasks(provider_id, status);

  CREATE TABLE escrows (
    task_id     TEXT PRIMARY KEY REFERENCES tasks(id),
    client_id   TEXT NOT NULL REFERENCES users(id),
    provider_id TEXT NOT NULL REFERENCES users(id),
    amount      INTEGER NOT NULL CHECK (amount > 0),
    status      TEXT NOT NULL CHECK (status IN ('HELD', 'RELEASED', 'REFUNDED')),
    created_at  TEXT NOT NULL,
    settled_at  TEXT
  );

  CREATE TABLE task_events (
    id          INTEGER PRIMARY KEY,
    task_id     TEXT NOT NULL REFERENCES tasks(id),
    actor_id    TEXT NOT NULL REFERENCES users(id),
    action      TEXT NOT NULL,
    from_status TEXT,
    to_status   TEXT NOT NULL,
    note        TEXT,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX task_events_task ON task_events(task_id);

  CREATE TABLE disputes (
    task_id         TEXT PRIMARY KEY REFERENCES tasks(id),
    opened_by       TEXT NOT NULL REFERENCES users(id),
    reason          TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
    outcome         TEXT CHECK (outcome IN ('RELEASE', 'REFUND')),
    resolved_by     TEXT REFERENCES users(id),
    resolution_note TEXT,
    created_at      TEXT NOT NULL,
    resolved_at     TEXT
  );

  CREATE TABLE reviews (
    id          TEXT PRIMARY KEY,
    task_id     TEXT NOT NULL REFERENCES tasks(id),
    reviewer_id TEXT NOT NULL REFERENCES users(id),
    reviewee_id TEXT NOT NULL REFERENCES users(id),
    rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment     TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    UNIQUE (task_id, reviewer_id)
  );
  CREATE INDEX reviews_reviewee ON reviews(reviewee_id);

  CREATE TABLE notifications (
    id         INTEGER PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,
    data       TEXT NOT NULL,   -- JSON
    read_at    TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX notifications_user ON notifications(user_id, read_at);

  -- Outbox for the blockchain anchoring worker (IMPLEMENTATION_PLAN.md §4).
  CREATE TABLE blockchain_transactions (
    id                INTEGER PRIMARY KEY,
    credit_tx_id      TEXT NOT NULL UNIQUE REFERENCES credit_transactions(id),
    action            TEXT NOT NULL CHECK (action IN ('ISSUE', 'CREATE_ESCROW', 'RELEASE', 'REFUND',
                        'RESOLVE_RELEASE', 'RESOLVE_REFUND')),
    payload           TEXT NOT NULL,   -- JSON, bytes32 IDs already derived
    status            TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SUBMITTED', 'CONFIRMED', 'FAILED')),
    tx_hash           TEXT,
    block_number      INTEGER,
    attempts          INTEGER NOT NULL DEFAULT 0,
    last_error        TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  );
  CREATE INDEX blockchain_tx_status ON blockchain_transactions(status, id);

  CREATE TABLE audit_log (
    id         INTEGER PRIMARY KEY,
    actor_id   TEXT REFERENCES users(id),
    action     TEXT NOT NULL,
    target     TEXT,
    data       TEXT,   -- JSON
    created_at TEXT NOT NULL
  );
  `,

  /* 2 — retry scheduling for the anchoring worker */ `
  ALTER TABLE blockchain_transactions ADD COLUMN next_attempt_at TEXT;
  CREATE INDEX blockchain_tx_pending ON blockchain_transactions(id) WHERE status <> 'CONFIRMED';
  `,

  /* 3 — provider-written FAQs per listing: JSON array of { question, answer }, validated by the API */ `
  ALTER TABLE listings ADD COLUMN faqs TEXT NOT NULL DEFAULT '[]';
  `,

  /* 4 — indexes for balance polling, email tokens and the default listing order (these were full scans) */ `
  CREATE INDEX escrows_client ON escrows(client_id, status);
  CREATE INDEX escrows_provider ON escrows(provider_id, status);
  CREATE INDEX email_tokens_user ON email_tokens(user_id, purpose);
  CREATE INDEX listings_status_created ON listings(status, created_at);
  `,

  /* 5 — task events may have no actor (NULL = the platform itself, e.g. automatic release) */ `
  CREATE TABLE task_events_new (
    id          INTEGER PRIMARY KEY,
    task_id     TEXT NOT NULL REFERENCES tasks(id),
    actor_id    TEXT REFERENCES users(id),
    action      TEXT NOT NULL,
    from_status TEXT,
    to_status   TEXT NOT NULL,
    note        TEXT,
    created_at  TEXT NOT NULL
  );
  INSERT INTO task_events_new (id, task_id, actor_id, action, from_status, to_status, note, created_at)
    SELECT id, task_id, actor_id, action, from_status, to_status, note, created_at FROM task_events;
  DROP TABLE task_events;
  ALTER TABLE task_events_new RENAME TO task_events;
  CREATE INDEX task_events_task ON task_events(task_id);
  `,

  /* 6 — automatic release: which delivery (its tasks.updated_at) the client was last warned about, and when that
         delivery is released. Both are set by the warning; a newer delivery makes them stale. */ `
  ALTER TABLE tasks ADD COLUMN reminded_delivery_at TEXT;
  ALTER TABLE tasks ADD COLUMN auto_release_at TEXT;
  `,
];
