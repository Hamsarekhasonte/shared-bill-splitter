ALTER TABLE shares ADD COLUMN paid_cents INTEGER NOT NULL DEFAULT 0
  CONSTRAINT shares_paid_cents_nonnegative CHECK (typeof(paid_cents) = 'integer' AND paid_cents >= 0);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  share_id INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL CONSTRAINT payments_amount_positive CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  idempotency_key TEXT NOT NULL CONSTRAINT payments_idempotency_key_unique UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CONSTRAINT payments_share_fk FOREIGN KEY (share_id) REFERENCES shares(id) ON DELETE CASCADE
);
CREATE INDEX payments_share_idx ON payments(share_id, id);

INSERT INTO payments (share_id, amount_cents, idempotency_key, created_at)
SELECT id, amount_cents, idempotency_key, paid_at FROM shares WHERE paid_at IS NOT NULL;
UPDATE shares SET paid_cents = amount_cents WHERE paid_at IS NOT NULL;

CREATE TRIGGER payments_cannot_exceed_share BEFORE INSERT ON payments
WHEN (SELECT paid_cents + NEW.amount_cents > amount_cents FROM shares WHERE id = NEW.share_id)
BEGIN
  SELECT RAISE(ABORT, 'payment exceeds outstanding share balance');
END;
