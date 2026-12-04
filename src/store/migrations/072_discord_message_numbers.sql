-- Discord message numbering.
--
-- A Discord message is identified by a Snowflake, whose high 42 bits are a
-- millisecond timestamp: two messages one millisecond apart differ by about
-- four million. Core treats `messages.message_no` as a small dense number (range
-- widths, reply references, group-memory ids), so the Discord edge hands out its
-- own consecutive number per Chat and keeps the Snowflake beside it.
--
-- `discord_chat_state` holds the counter. It has to be a row of its own: the
-- bot's own messages are recorded by the send path in a later transaction, so
-- `MAX(message_no) + 1` would race an inbound message for the same number.
-- Numbers start at 1; group memory requires `message_no >= 1`.
--
-- Neither table is retained by age: both are removed with their Chat, and an
-- admin Chat deletion cascades to them.

CREATE TABLE discord_chat_state (
  chat_id INTEGER PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  guild_id INTEGER NOT NULL,
  next_message_no INTEGER NOT NULL DEFAULT 1 CHECK (next_message_no >= 1)
) STRICT;

CREATE TABLE discord_message_numbers (
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_no INTEGER NOT NULL CHECK (message_no >= 1),
  discord_message_id INTEGER NOT NULL,
  PRIMARY KEY (chat_id, message_no)
) STRICT;

-- A Snowflake has exactly one number in its Chat; this is also what makes a
-- Gateway resume that replays an event idempotent.
CREATE UNIQUE INDEX discord_message_numbers_snowflake_key
  ON discord_message_numbers(chat_id, discord_message_id);
