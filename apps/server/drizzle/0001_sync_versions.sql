-- Every insert or update of a synced row gets the next version from its user's counter.
-- The client asks "give me everything with version > N" and remembers the highest it saw.
--
-- Why a per-user counter and not one global sequence: with a sequence, transaction A can take
-- version 10, transaction B take 11 and commit first. A client pulling at that moment sees 11,
-- remembers 11, and never sees row 10 once A commits. Here, taking a version locks the user's row
-- until the transaction commits, so a user's versions always become visible in order.
-- The cost is that writes for one user run one at a time, which we want anyway (SPEC.md,
-- "Orchestration").
CREATE FUNCTION bump_sync_version() RETURNS trigger AS $$
BEGIN
  UPDATE users SET sync_version = sync_version + 1
    WHERE id = NEW.user_id
    RETURNING sync_version INTO NEW.version;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER accounts_sync_version BEFORE INSERT OR UPDATE ON accounts
  FOR EACH ROW EXECUTE FUNCTION bump_sync_version();
--> statement-breakpoint
CREATE TRIGGER tags_sync_version BEFORE INSERT OR UPDATE ON tags
  FOR EACH ROW EXECUTE FUNCTION bump_sync_version();
--> statement-breakpoint
CREATE TRIGGER messages_sync_version BEFORE INSERT OR UPDATE ON messages
  FOR EACH ROW EXECUTE FUNCTION bump_sync_version();
--> statement-breakpoint
CREATE TRIGGER index_cards_sync_version BEFORE INSERT OR UPDATE ON index_cards
  FOR EACH ROW EXECUTE FUNCTION bump_sync_version();
