---
title: Try personas and tools in the Playground
description: Create a room, choose who speaks, release waiting messages into a real run, and tell replies, deliberate silence and failures apart — plus what does not apply in a room.
---

# Try personas and tools in the Playground

The Playground is the panel's built-in sandbox. What you type in a room is handled exactly like a real chat, with the same model configuration, but every output stays in the room and never reaches Telegram or Discord. It is the place to try a persona, watch replies and find out whether the model speaks at all, without touching a real chat.

A room is not a mock: releasing messages really calls the model, and really costs money. If you want to save spend, do not release.

## 1. Rooms and members

1. Next to **Rooms** in the left rail, choose **+** to create a room: give it a name and optionally a few **initial members**. Separate names with commas; each name becomes its own member.
2. **Members** lists the room's people. Admins and the bot carry a small label; ordinary members do not. Names may repeat, which is how you simulate two people with the same name. Roles only change the label — they grant no command permissions.
3. Choose who speaks by clicking a member, or with the avatar button above the message box. The bot never appears in that list.
4. Press **Enter** to send and **Shift+Enter** for a new line. Hover a message (the actions stay visible on touch) to choose **Reply** or **View run**; once you reply, the quoted message shows above the message box.

A message can carry up to four images, 10 MiB each, JPEG / PNG / WebP only.

## 2. Waiting for release, and releasing

Rooms have no "send and it runs" mode: new messages wait for release and start no model call.

- The status beside the room name shows **Running**, **Queued**, **N waiting for release** or **Idle**, in that priority. The colour always comes with the word.
- **Release N** seals the waiting messages into one batch, queues exactly one real run for it and bills only that batch. With nothing waiting, the button is disabled.
- Input is handled in arrival order; a room runs one invocation at a time, and a later batch waits for the one in flight.

![The Playground with two messages waiting for release and an empty run inspector](__DOCS_BASE__/screenshots/playground/hold-pending.en.light.png)

## 3. Read the timeline and the run inspector

The timeline only marks messages that need attention: **Waiting for release**, **Expired**, **Sending**, **Send failed**, **Outcome unknown**. Released inputs and successful sends carry no badge. The bot's output appears as room messages, and a reply quotes the message it answers.

The **Run inspector** on the right follows the room's newest run by default; use the picker to switch, or choose **Back to latest** to stop pinning. It shows:

- **Token usage**, plus cost, duration and tool calls.
- **Process**, in three parts: **Message release** (when it was released, the message it covered through, how many inputs it carried), **Agent run** (state, start and finish times, completion reason or error code), and **Message sends** (kind, state and **Jump to message** for each send).
- When a run ends without sending, Message sends says "The run ended without sending a message." That is the model's choice, not a failure.
- **Open full run record** at the bottom opens the same invocation detail page a Telegram chat uses, showing tool calls, model requests, room sends and the frozen context.
- **View run** on a message jumps straight to the run that sent it or released it.

![After a release: room output, the run inspector and the full-record entry](__DOCS_BASE__/screenshots/playground/release-result.en.light.png)

Three outcomes are different things:

- **A reply**: the bot's message appears in the timeline and the run is usually `completed`.
- **Deliberate silence**: the run ends and the process says it finished without sending anything. That is a normal result, not a failure.
- **A failure or abort**: expand **Agent run** for the error. `Outcome unknown` means a process interruption left the result unclear — check the timeline and the full record before retrying blindly.

## 4. Retry, and how it differs from Resume

A failed or aborted run offers **Retry this run** under **Agent run**, on narrow conditions:

- Only `failed` or `aborted` attempts can be retried; `outcome unknown`, completed and queued ones are refused.
- That attempt must have had **zero side effects**: no message sent, no tool call, no model call, and nothing written into the conversation context yet.
- It is refused when the room already has a later release, so the order cannot be scrambled.

The page states the reason when a retry is refused. A failed run in a real chat is a different mechanism: **Resume** in the invocation detail continues the latest failed run of one conversation (including an aborted one or one with an unknown outcome). Do not mix them up — a room retry means "this attempt never started", while Resume means "this attempt really ran, and continues from where it stopped".

## 5. The image generation cost boundary

The image generation switch lives in **Room settings** at the bottom of the rail, off by default. Turning it on lets that room's model call the image service for real, **which costs money**; the settings record who changed it last and when.

- The switch does not check the global image configuration: with no valid `image` section, turning it on still produces no images.
- Turning it off only blocks new image requests; generations already accepted finish and their receipts still return to the room.
- It has nothing to do with cost outside the room; the image setup itself is in [Image generation](image-generation.md).

## 6. A trial target for recurring alarms

The **Recurring alarms** target list includes every Playground room (shown as `Room: <name>`). To check what a periodic prompt does without letting it speak in a real group on the first try, point the alarm at a room, watch a few firings, then move it to a real chat.

Rules, cron and Run now are in [Scheduled tasks and recurring alarms](recurring-alarms.md); a saved alarm's target cannot change, so a different target means a new alarm.

## 7. What does not apply in a room

A room deliberately has fewer features, and does not read Telegram's settings:

- **No entry gate**: its settings come from `telegram.*`; rooms are unaffected and produce no gate decisions.
- **No active hours, `/ask`-only or proactive-reply sampling**: those are Telegram participation settings.
- **No stickers, alarms, dictionary writes or MCP tools**: rooms do not have them.
- A room has its own Memo entries and image assets, isolated from every Telegram chat; deleting the room deletes them.
- Room model usage is counted separately, so it does not consume a Telegram chat's daily budget, while the same configured limits still apply.

Room messages, runs and audit data follow `retention.online_days`; local image assets are kept through backups. Details are in [Upgrade, back up and restore](maintenance.md), [Data paths and retention](../configuration/storage.md) and the [`retention` field reference](../configuration/fields-retention.md).

## 8. Common misunderstandings

- **A room is not a mock**: releasing is a real model call, billed like a real chat.
- **Waiting for release is not pause**: it only parks new input; it does not cancel a queued run or stop a generation already started.
- **"Outcome unknown" is not a failure**: an interruption during a send may have left real side effects; check before deciding.
- **A room is not a group**: its members never appear in a real chat, and no @, topic or sticker happens here.
