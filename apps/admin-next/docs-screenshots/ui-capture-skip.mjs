/**
 * The one way a `ui-capture.mjs` scene opts out at run time. A scene that
 * detects the running revision cannot photograph it (a surface that only
 * exists on the other side of a change) throws `skip(reason)`; the runner logs
 * the scene and moves on instead of failing the whole phase.
 */
export class SceneSkipped extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(reason);
    this.name = 'SceneSkipped';
  }
}

/** @param {string} reason What the scene looked for and did not find. */
export function skip(reason) {
  throw new SceneSkipped(reason);
}
