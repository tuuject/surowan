import type { GeneratedPictureRef } from '../../src/capabilities/send/picture-types.ts';

/**
 * One output of a finished generation as the library records it, for the send
 * pipeline's resolver. `read` counts how often the file is opened, so a test can
 * say which outputs a send really read. The size defaults to a 1 x 1 picture,
 * which is all a test needs when its bytes are placeholders.
 */
export interface PictureStub {
  readonly assetId: string;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mime: string;
  readonly width?: number;
  readonly height?: number;
  /** Called with the asset id every time the file is read; throw to simulate a missing file. */
  readonly onRead?: (assetId: string) => void;
}

export function pictureRef(stub: PictureStub): GeneratedPictureRef {
  return {
    assetId: stub.assetId,
    fileName: stub.fileName,
    mime: stub.mime,
    width: stub.width ?? 1,
    height: stub.height ?? 1,
    byteSize: stub.bytes.byteLength,
    read: () => {
      stub.onRead?.(stub.assetId);
      return stub.bytes;
    },
  };
}

/** A resolver that knows exactly one generation (by id) and authorizes nothing else. */
export function generationResolver(generationId: string, pictures: readonly PictureStub[]) {
  return {
    resolve: (id: string): readonly GeneratedPictureRef[] | undefined =>
      id === generationId ? pictures.map(pictureRef) : undefined,
  };
}
