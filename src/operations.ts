import { type Opt, ensure, readJson } from './config.js';
import type { Api } from './http.js';
import { brief, loadPage, summaryField, field, revision } from './tree.js';
import { createPage, metadata } from './create.js';
import { Draft, commit, restore } from './edit.js';
import { modify } from './widgets.js';
import { configureTable, configureSubtables, completeCurrentDetails } from './configure.js';
import { changeMenu } from './pages/menu.js';
import { recordChange } from './pages/changelog.js';
import { fillPage } from './pages/fill.js';
import { readPage } from './pages/read.js';

export async function run(api: Api, cmd: string, o: Opt) {
  if (cmd === 'collection inspect') {
    const m = await api.collection(o.name);
    return { name: m.name, title: m.title, fields: m.fields.map(summaryField) };
  }
  if (cmd === 'field inspect') return summaryField(field(await api.collection(o.collection), o.field));
  if (cmd === 'page list') {
    ensure(/^\d+$/.test(o.parent), '请输入父菜单 ID');
    const routes = await api.routes({ parentId: o.parent });
    return { routes: routes.map(brief), possiblyTruncated: routes.length === 100 };
  }
  if (cmd === 'group create' || cmd === 'page move') return changeMenu(api, cmd, o);
  if (cmd === 'page create' || cmd === 'page build') return createPage(api, cmd, o);
  if (cmd.startsWith('field ') || cmd.startsWith('collection ')) return metadata(api, cmd, o);
  const read = cmd === 'page inspect' || cmd === 'page verify';
  const page = await loadPage(api, o.page, !read);
  if (read) return readPage(api, page, cmd, o);
  if (cmd === 'sample ensure') return api.ensureSample(page, o);
  const draft = new Draft(page.schema);
  if (cmd === 'page restore') restore(api, draft, o);
  else if (cmd === 'page fill') await fillPage(api, draft, o);
  else if (cmd === 'table configure') await configureTable(api, draft, o, readJson(o.file));
  else if (cmd === 'details subtables') await configureSubtables(api, draft, o, readJson(o.file));
  else if (cmd === 'details current') completeCurrentDetails(api, draft, o);
  else await modify(api, draft, cmd, o);
  if (cmd !== 'page restore' && draft.changes.length && revision(draft.root) !== revision(page.schema))
    recordChange(draft, cmd, o.note);
  return commit(api, page, draft, cmd, o);
}
