import { type DocsCatalog, loadDocsCatalog } from '../mcp/docs/index.ts';
import { loadSkillCatalog, MCP_SKILL_NAME, SKILL_ROOT, type SkillCatalog } from '../mcp/skills.ts';

/**
 * The packed Help Center, loaded once and shared by every reader that serves it:
 * the MCP documentation tools and the `/api/docs*` routes. Both answer from the
 * same cache, so a lookup cannot disagree with a tool call, and a manual that
 * becomes readable again is picked up without a restart (the failed load is
 * dropped, exactly as the MCP endpoint did).
 */
export interface DocsServiceOptions {
  /** The skill directory whose Markdown joins the manual tree; defaults to the MCP skill. */
  readonly skillRoot?: string;
  readonly skillName?: string;
  /** Override for the packed manual directory; tests and packaged hosts relocate it. */
  readonly manualRoot?: string;
}

export class DocsService {
  readonly #options: DocsServiceOptions;
  #skill: Promise<SkillCatalog> | undefined;
  #catalog: Promise<DocsCatalog> | undefined;

  constructor(options: DocsServiceOptions = {}) {
    this.#options = options;
  }

  /**
   * The skill snapshot this service was built from, which is also the one the
   * MCP endpoint publishes as its guide and its resources. One snapshot per
   * endpoint means a file that changes on disk cannot make `surowan_skill_read`
   * and a document lookup disagree about the same guide.
   *
   * A snapshot is dropped again when the load rejects or comes back empty: an
   * unreadable directory reads as an empty catalog rather than an error, so
   * caching that would pin the failure for the life of the process and the
   * endpoint would keep serving an empty guide after the directory returns.
   */
  skill(): Promise<SkillCatalog> {
    this.#skill ??= loadSkillCatalog(
      this.#options.skillRoot ?? SKILL_ROOT,
      this.#options.skillName ?? MCP_SKILL_NAME,
    ).then(
      (catalog) => {
        if (catalog.entries.length === 0) {
          this.#skill = undefined;
        }
        return catalog;
      },
      (error: unknown) => {
        this.#skill = undefined;
        throw error;
      },
    );
    return this.#skill;
  }

  async catalog(): Promise<DocsCatalog> {
    this.#catalog ??= this.skill().then((skillCatalog) =>
      loadDocsCatalog({
        skillCatalog,
        ...(this.#options.manualRoot === undefined ? {} : { manualRoot: this.#options.manualRoot }),
      }),
    );
    try {
      return await this.#catalog;
    } catch (error) {
      // A repaired manual directory must be readable without a restart.
      this.#catalog = undefined;
      throw error;
    }
  }
}
