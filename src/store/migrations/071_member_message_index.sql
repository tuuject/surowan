-- `search_member_messages` reads one member's messages in one Chat, newest
-- first. The sender is stored on the revision and had no index, so the query
-- read every message of the Chat and filtered by sender afterwards; on a large
-- Chat that is an Invocation hot path doing a full conversation scan.
-- (sender_id, message_id) answers "which messages did this sender write" and
-- lets the join reach `messages` by primary key. See messages.ts: the reader
-- pins that order with a CROSS JOIN because SQLite otherwise prefers the
-- Chat's history index.
CREATE INDEX message_revisions_sender_idx
  ON message_revisions(sender_id, message_id);
