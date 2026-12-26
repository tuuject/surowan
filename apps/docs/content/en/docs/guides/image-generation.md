---
title: Image generation
description: Enable and configure image generation models, draw or request original files in chat, use the workbench, records and asset library, and understand backups and billing.
---

# Image generation

Image generation is an optional capability separate from [Image understanding](vision.md), currently provided through image models on OpenRouter.

## Enabling and configuring

Without an `image` section in `config.jsonc`, image generation is disabled: the bot runs normally, the model simply has no image tools, and the panel hides the image pages. Enabling it on the **Image generation → Image settings** page is recommended:

![Image settings with the feature enabled and a model added](__DOCS_BASE__/screenshots/images/image-settings.en.light.png)

1. Tick **Enable image generation**.
2. **Key source**: reuse a saved OpenRouter credential (for example the one you already stored on the Providers page) or enter a new API key. Leave an existing credential empty to keep it.
3. Search and select a model in **OpenRouter image model**, choose a **Provider**, and choose **Add selected model**. The model name, internal ID, routing tag, reference-image limit, output limit, aspect ratios, quality levels and resolution tiers are filled in for you.
4. Every model card has a **Usage & prompt notes** field (up to 1000 characters) for the styles and prompt conventions this model suits. It is guidance for the chat agent, **never sent upstream**. Leave it empty for no preference, and never put a key in it.
5. Models you saved earlier can be refreshed with **Sync capabilities** on the **Image models** panel: it re-reads what each model's provider advertises on OpenRouter and updates those capabilities (ratios, quality levels, resolution tiers and so on) in the list (use it when an older model shows **Resolution: not synced**). It only changes the unsaved list, so nothing is written until you choose **Save and apply**; a row that cannot be read keeps its old capabilities and says why in the list. Models you just added are already filled in, so you only need this for models added earlier, or after OpenRouter changes what a model supports.
6. Choose **Save and apply**. It takes effect immediately, with no restart.

What a model can actually do (ratios, quality levels, resolution tiers and so on) is limited to what the chosen provider advertises and what Surowan supports. Models that require a reference image, or that only output SVG, cannot be added yet, and the page says why. A failed catalogue fetch never clears the models you already configured.

A few behaviours:

- API key plaintext goes only into the **Keychain** (`key.json`) next to the configuration; `config.jsonc` keeps a credential reference.
- Turning the switch off deletes the whole `image` section, but the Keychain entry stays until you remove it on the **Keychain** page.
- If the configuration file changed elsewhere, saving reports a conflict; reload and try again.
- When the settings page says enabled but the workbench still says disabled, look for `image_service_warning` in the log (an unreadable credential, for example), fix it, then apply the configuration from **Settings**.

Writing the section by hand works too; fields are in [Image generation settings](../configuration/image.md) and the [`image` field reference](../configuration/fields-image.md):

```jsonc
{
  "image": {
    "credentials": { "openrouter": { "env": "OPENROUTER_API_KEY" } },
    "models": [
      {
        "id": "gpt-image-1",
        "name": "GPT Image",
        "provider": "openrouter",
        "upstreamModel": "openai/gpt-image-1",
        "credentialRef": "openrouter",
        "providerTag": "openrouter",
        "capabilities": {
          "imageInput": true,
          "maxInputImages": 4,
          "maxOutputs": 4,
          "aspectRatios": ["auto", "1:1", "4:3"],
          "resolutionClasses": ["auto", "low", "medium", "high"]
        }
      }
    ]
  }
}
```

## Generating in chat

Once enabled, ask in the conversation: "draw a neon street in the rain" or "repaint that photo as a watercolour". You can ask for a size, such as "make it 2K", or name an asset your administrator shared, such as "use the Soft Watercolour prompt". The finished pictures arrive in the conversation, as an album if there is more than one.

Boundaries worth knowing:

- **You can use pictures from the current conversation or from the shared image library.** Private and archived images and prompt assets are not available in chat.
- **At most 3 generations in progress at once per invocation.** Each finished generation frees its slot, so asking for one revision after another never runs out; a fourth request sent while three are still running waits until one of them finishes. Resuming a failed run does not redo a generation it already submitted, and does not bill again; clicking Generate again, or having the model submit again, creates a new billed generation.
- **Delivered pictures are not re-delivered by default**: the same output of the same generation is not sent twice because of a repeated call or a late receipt.
- **Pictures too large are reduced before they go out as photos**: a generated picture over the platform's photo limits (Telegram: 10 MB each, width plus height at most 10000, aspect ratio at most 20; Discord: 20 MiB per file, and an album's files together must fit one 25 MiB request) is compressed to a smaller copy before sending, usually a JPEG; a picture with transparency is flattened onto white on Telegram and keeps its transparency (WebP) on Discord. A picture that already fits is sent unchanged, and the original in the library is never changed, so the original can still be sent as a file. Virtual rooms work the same way: a room's own picture library takes at most 10 MiB and 40 million pixels per picture, so a larger generated picture is reduced before it is placed in the room, and one that fits is stored as it is. When a picture cannot be made to fit (an extreme aspect ratio or too many pixels), the send is refused before any request; if its original fits the platform's file limit the model falls back to a file, and if it does not (on Discord a photo and a file share the same 20 MiB) it tells you honestly that the picture cannot be sent.
- **Asking for the original file** is covered below.
- A failed generation is explained in the model's own words; it does not retry in a loop.
- Disabling image generation removes the capability from the model and the panel immediately; re-enabling restores it immediately.

## Original files

Telegram compresses pictures sent as photos. Only when a user explicitly asks for "the original" or "as a file" does the model switch to `send` with `kind: file`:

- Pictures the bot generated: the original files produced by the image service. Replying "send the original" to that picture sends every original of that delivery.
- If the original has been cleaned up, the model says it is unavailable instead of substituting the compressed copy.
- Originals are never compressed: Telegram takes at most 50 MB per file, Discord 20 MiB per file (about 25 MiB of files in one message). A larger file is refused before any request, and the model sends that picture as an image instead, which reduces it to fit.
- A file send does not count as an image delivery, so it does not affect the duplicate-delivery rule.
- Playground rooms have no file messages, so this does not work there.

For ordinary chat photos and stickers, see [Image understanding](vision.md#original-files).

## The three panel pages

**Image generation** is the workbench:

![The image workbench with an inline asset reference in the prompt](__DOCS_BASE__/screenshots/images/generate-workbench.en.light.png)

1. Write the prompt, or insert assets at the caret. Reference images sit in the left column: the 8 most recent pictures sent in a chat or uploaded in the panel, in a 4×2 grid without AI-generated results, with **More** (filter the whole library by text and source) and **Upload reference image** below them. Prompt assets sit in the right column. The columns sit side by side on wide screens and stack on narrow ones.
2. Picking a reference image inserts `{{image:<asset id>}}`; picking a prompt asset inserts `{{prompt:<asset id>}}`. Both land at the caret, or at the end when there is none. Each reference shows up in the box as a chip (**Prompt:** name, **图 N:** name); deleting the chip deletes the reference.
3. Below the box, the assets this run uses are listed in order: a **Referenced images** row of thumbnails with names and the number each picture will get, then **Referenced prompt assets**, each with its name and body and an **Expand**/**Collapse** toggle for a long body. The remove button on either row deletes every reference to that asset. On submit each `{{image:…}}` becomes a `图 1`, `图 2` label in place, and that order is the order the pictures reach the image model.
4. **Resolve preview** shows the final prompt and costs nothing.
5. Pick a model, aspect ratio, resolution, quality and count. Only the values the selected model supports are offered: a model without resolution support has no **Resolution** field, and a quality field appears only when there is more than **Auto**. A model that works in tiers shows the pixels each tier produces, for example `2K (2736 × 1536)`, and the numbers follow the aspect ratio. The model field preselects the first configured model. If **Count** only offers 1 for a model you added earlier, choose **Sync capabilities** in **Image settings** and then **Save and apply**; after that one run can make up to 10 images.
6. Choose **Generate**. **This run's outputs** reserves a place for every image right away and shows how many are done; images are made one after another, and each appears as soon as it is finished, without a refresh. An image that could not be made says why and does not affect the others. Every submit is a new generation, and each image is billed separately; an accidental double click or a held Enter key counts as one.

**Generation history** shows your generation records:

![A completed image generation record](__DOCS_BASE__/screenshots/images/generation-record.en.light.png)

The default grid shows the first image from each task, or its status if there is no image yet. Choose **List view** in the toolbar to switch to a table. Select a task in the grid or a generation ID in the list to open **Task details**. The summary shows the status, model and submission time; below it you can see the outputs, reference images and final prompt. For a failed task, choose **Retry** at the top. Choose **Reuse** at the top to open **Image generation** with this task's prompt, reference images in the same order and settings already filled in, ready to edit and generate again.

**Image assets** holds prompt assets and the reference-image library:

![Image assets with the agent-visibility toggle and AI extraction](__DOCS_BASE__/screenshots/images/image-assets.en.light.png)

- The **Images** tab shows large previews by default. Choose **List view** to switch to a table. Finished pictures enter the library automatically, and you can upload reference images (up to 20 MiB each). Under **Filters**, search by name, description, category or keywords: the query is split on whitespace, each term may hit any of those fields, assets that match every term are preferred, and if none do the list falls back to assets that match any term, ranked by how many terms they match. You can also use **Source** to list only pictures that are **AI generated**, **Sent in chat**, a **Panel upload** or **From a tool**, then choose **Search**. The last are pictures the bot got from a tool and then used as a reference, such as avatars and web page images. Choose **Edit** to change an image's name, description, category or keywords. You can also archive images you no longer use.
- On the **Prompt assets** tab, choose **Edit** to change the name and prompt text.
- Both kinds of assets start **Private**. Turn on **Agent can use this asset** and save to let the agent find it in chat and use it as a reference image or insert the prompt text. Private assets are still available to administrators on the **Image generation** page.
- **Suggest with AI** asks the tool model to look at the picture and propose a name and keywords. It is a **billed** call, and it only fills the form: nothing is stored until you save. When the tool model cannot read images, the panel explains why, links to the tool model settings, and lets you pick an image-capable model for this one extraction (the choice is not saved).
- Saving submits only the fields you changed, so another admin's edit while the dialog was open is not silently overwritten.
- Archived assets disappear from the pickers and from the agent's search results; generations that already referenced them are unaffected.

## Retention, backup and cost

- Generation records and asset records are cleaned up by `retention.online_days`; original files are removed with the data directory.
- `backup` snapshots the SQLite database and copies `<data_dir>/images` into a `.images/` directory next to the backup file, so a restore puts both back together. See [Upgrade, back up and restore](maintenance.md).
- Each generation is billed by the upstream provider at its own prices (locally there is no extra quota, only the "at most 3 in progress at once per invocation" gate); **Suggest with AI** spends Tool model tokens.

Related pages: [Image understanding](vision.md), [Stickers and sticker sets](stickers.md), [Image generation settings](../configuration/image.md), [Model metadata catalog](../configuration/models-dev.md), [Upgrade, back up and restore](maintenance.md), [Try personas and tools in the Playground](playground.md).
