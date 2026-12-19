/**
 * One authorized image input for an image-generation submission. `media` is a
 * conversation media row resolved from an `img_` reference; `toolImage` is a
 * Chat-owned local tool-image asset id resolved from a `toolimg_` reference.
 */
export type GenerationInputImage =
  | { readonly kind: 'media'; readonly mediaId: bigint }
  | { readonly kind: 'toolImage'; readonly assetId: string };
