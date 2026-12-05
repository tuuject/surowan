/**
 * One output of a finished generation, as the library records it: what is known
 * without opening the file. A generation can hold many outputs of any size, so
 * resolving one reads none of them; `read` is called only for the pictures a
 * send will really fit or publish.
 */
export interface GeneratedPictureRef {
  readonly assetId: string;
  readonly fileName: string;
  readonly mime: string;
  /** Pixels, as the library measured them when it verified the file. */
  readonly width: number;
  readonly height: number;
  /** Size of the stored file in bytes. */
  readonly byteSize: number;
  /** Reads the stored file; throws when it cannot be read. */
  readonly read: () => Uint8Array;
}

/** An output of a finished generation with its bytes in hand, ready to be sent as it is or fitted. */
export interface GeneratedPicture {
  readonly assetId: string;
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
}
