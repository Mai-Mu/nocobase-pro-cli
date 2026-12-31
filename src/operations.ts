import { type Opt, readJson } from './config.js';
import type { Api } from './http.js';
import { loadPage, summaryField, field, revision } from './tree.js';
import { createPage, metadata } from './create.js';
import { Draft, commit, restore } from './edit.js';
import { modify } from './widgets.js';
import { configureTable, configureSubtables, completeCurrentDetails } from './configure.js';
import { listPages } from './pages/inventory.js';
import { appendPopups } from './pages/popups.js';
import { changeMenu } from './pages/menu.js';
import { recordChange } from './pages/changelog.js';
import { fillPage } from './pages/fill.js';
import { readPage } from './pages/read.js';
import { inspectSamples, sampleReminder } from './sample.js';
import { listCollections, collectionDefinition, fieldDefinition, lookupIds } from './catalog.js';

export async function run(api: Api, cmd: string, o: Opt) {
  if (cmd === 'collection list') return listCollections(api, o);
  if (cmd === 'collection lookup') return lookupIds(api, o);
  if (cmd === 'collection categorize' || cmd === 'collection restore-categories')
    return api.categorize(cmd, o);
  if (cmd === 'collection inspect') {
    const m = await api.collection(o.name);
    if (o.definition) return collectionDefinition(m);
    return { name: m.name, title: m.title, fields: m.fields.map(summaryField) };
  }
  if (cmd === 'field inspect') {
    const f = field(await api.collection(o.collection), o.field);
    return o.definition ? fieldDefinition(f) : summaryField(f);
  }
  if (cmd === 'page list') return listPages(api, o);
  if (cmd === 'group create' || cmd === 'page move') return changeMenu(api, cmd, o);
  if (cmd === 'page create') return createPage(api, cmd, o);
  if (cmd === 'page build') return sampleReminder(api, await createPage(api, cmd, o), o.parent);
  if (cmd.startsWith('field ') || cmd.startsWith('collection ')) return metadata(api, cmd, o);
  const read = cmd === 'page inspect' || cmd === 'page verify';
  const page = await loadPage(api, o.page, !read && cmd !== 'sample inspect');
  if (cmd === 'sample inspect') return inspectSamples(api, page, o);
  if (cmd === 'page verify' && o.samples) {
    const samples = await inspectSamples(api, page, o);
    return { ...(await readPage(api, page, cmd, o)), samples };
  }
  if (read) return readPage(api, page, cmd, o);
  if (cmd === 'sample ensure') return api.ensureSample(page, o);
  const draft = new Draft(page.schema);
  if (cmd === 'page restore') restore(api, draft, o);
  else if (cmd === 'page fill') await fillPage(api, draft, o);
  else if (cmd === 'table configure') await configureTable(api, draft, o, readJson(o.file));
  else if (cmd === 'table popups') await appendPopups(api, draft, o, readJson(o.file));
  else if (cmd === 'details subtables') await configureSubtables(api, draft, o, readJson(o.file));
  else if (cmd === 'details current') completeCurrentDetails(api, draft, o);
  else await modify(api, draft, cmd, o);
  if (cmd !== 'page restore' && draft.changes.length && revision(draft.root) !== revision(page.schema))
    recordChange(draft, cmd, o.note);
  const result = await commit(api, page, draft, cmd, o);
  return ['page fill', 'table configure', 'table popups', 'details current'].includes(cmd)
    ? sampleReminder(api, result, page.route.parentId)
    : result;
}
