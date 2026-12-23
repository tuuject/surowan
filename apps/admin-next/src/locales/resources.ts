import { brand } from './en/brand.ts';
import { common } from './en/common.ts';
import { connection } from './en/connection.ts';
import { decisionGate } from './en/decision-gate.ts';
import { dictionary } from './en/dictionary.ts';
import { harness } from './en/harness.ts';
import { image } from './en/image.ts';
import { invocations } from './en/invocations.ts';
import { layout } from './en/layout.ts';
import { mcp } from './en/mcp.ts';
import { models } from './en/models/index.ts';
import { pages } from './en/pages.ts';
import { playground } from './en/playground.ts';
import { search } from './en/search.ts';
import { sectionedPage } from './en/sectioned-page.ts';
import { brand as brandZh } from './zh-CN/brand.ts';
import { common as commonZh } from './zh-CN/common.ts';
import { connection as connectionZh } from './zh-CN/connection.ts';
import { decisionGate as decisionGateZh } from './zh-CN/decision-gate.ts';
import { dictionary as dictionaryZh } from './zh-CN/dictionary.ts';
import { harness as harnessZh } from './zh-CN/harness.ts';
import { image as imageZh } from './zh-CN/image.ts';
import { invocations as invocationsZh } from './zh-CN/invocations.ts';
import { layout as layoutZh } from './zh-CN/layout.ts';
import { mcp as mcpZh } from './zh-CN/mcp.ts';
import { models as modelsZh } from './zh-CN/models/index.ts';
import { pages as pagesZh } from './zh-CN/pages.ts';
import { playgroundZh } from './zh-CN/playground.ts';
import { search as searchZh } from './zh-CN/search.ts';
import { sectionedPage as sectionedPageZh } from './zh-CN/sectioned-page.ts';

/**
 * English is the source catalog: Chinese must mirror its key structure
 * (enforced by `typeof en` below and the `Catalog` annotation, see
 * `./catalog.ts`). Areas are NESTED, not spread: keys are addressed as
 * `t('area.group.name')`.
 */
const en = {
  common,
  connection,
  brand,
  layout,
  invocations,
  models,
  pages,
  image,
  dictionary,
  harness,
  decisionGate,
  playground,
  search,
  sectionedPage,
  mcp,
};

const zhCN: typeof en = {
  common: commonZh,
  connection: connectionZh,
  brand: brandZh,
  layout: layoutZh,
  invocations: invocationsZh,
  models: modelsZh,
  pages: pagesZh,
  image: imageZh,
  dictionary: dictionaryZh,
  harness: harnessZh,
  decisionGate: decisionGateZh,
  playground: playgroundZh,
  search: searchZh,
  sectionedPage: sectionedPageZh,
  mcp: mcpZh,
};

export { en, zhCN };

export const resources = {
  en: { translation: en },
  'zh-CN': { translation: zhCN },
};
