import { type DocsCatalog, loadDocsCatalog } from '../mcp/docs/index.ts';
import { loadSkillCatalog, MCP_SKILL_NAME, SKILL_ROOT } from '../mcp/skills.ts';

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
  #catalog: Promise<DocsCatalog> | undefined;

  constructor(options: DocsServiceOptions = {}) {
    this.#options = options;
  }

  async catalog(): Promise<DocsCatalog> {
    this.#catalog ??= this.#load();
    try {
      return await this.#catalog;
    } catch (error) {
      this.#catalog = undefined;
      throw error;
    }
  }

  #load(): Promise<DocsCatalog> {
    const skillName = this.#options.skillName ?? MCP_SKILL_NAME;
    const root = this.#options.skillRoot ?? SKILL_ROOT;
    return loadSkillCatalog(root, skillName).then((skillCatalog) =>
      loadDocsCatalog({
        skillCatalog,
        ...(this.#options.manualRoot === undefined ? {} : { manualRoot: this.#options.manualRoot }),
      }),
    );
  }
}
