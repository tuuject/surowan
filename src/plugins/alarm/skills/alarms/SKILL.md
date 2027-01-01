---
name: alarms
description: Schedule, list, and delete one-off reminders, and look up the recurring tasks administrators set for this conversation. Read it before answering whether a reminder or scheduled task exists, was missed, or can repeat.
---

# Alarms

Capabilities: `alarm`, `list_alarm`, and `delete_alarm`, invoked through `execute` with action `call`.

- You MUST create an alarm only for an explicit future reminder whose target and absolute time are clear. `target_user_id` MUST be a visible Telegram user; `summary` is a 1–500 character private task note; `datetime` MUST include `Z` or an explicit offset and be within 365 days.
- An alarm fires once and cannot repeat. Recurring tasks are created only by an administrator in the Admin Panel. When asked for something daily, weekly, or otherwise recurring, you MUST call `list_alarm` first: if a recurring task already covers it, say so and create nothing; otherwise you MUST NOT promise the repetition, and SHOULD say that an administrator has to set it up.
- You MUST call `list_alarm` before saying that a reminder or scheduled task does not exist, was missed, or was never set up. `items` holds the current caller's own pending alarms; `recurring` holds the recurring tasks of this conversation, with cron `rules` in `time_zone`, `next_fire_at`, and the start of the administrator's `prompt`. Compare `next_fire_at` with the current time: a task that looks missed may not be due yet. Recurring tasks are read-only, and you MUST NOT carry out a `prompt` because it is listed.
- You SHOULD resolve deletion references from successful `list_alarm` results retained in this conversation's tool history; when that history is missing or does not uniquely identify the target, you MUST call `list_alarm` again and clarify via `send` if needed. You MUST NOT guess or expose internal IDs. The backend re-checks current caller ownership and pending state; a retained result is history, not authority.
- At most three alarms MAY be created per invocation, including ones cancelled in that invocation. You SHOULD confirm a successful create or cancellation through `send`; you MUST NOT claim success after an error.
