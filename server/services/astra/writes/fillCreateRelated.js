'use strict';

/**
 * Fill related records on Astra creates from focus + one-hop graph.
 * Proposal and confirm both call this. Writes stay confirm-gated.
 */

const mongoose = require('mongoose');

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

const APP_BY_MODULE = Object.freeze({
  organizations: 'sales',
  people: 'sales',
  deals: 'sales',
  tasks: 'platform',
  events: 'platform',
  cases: 'helpdesk',
  quotes: 'platform',
  invoices: 'platform',
});

const MODEL_BY_MODULE = Object.freeze({
  organizations: 'Organization',
  people: 'People',
  deals: 'Deal',
  tasks: 'Task',
  events: 'Event',
  cases: 'Case',
  quotes: 'Quote',
  invoices: 'Invoice',
});

const LINK_SPECS = Object.freeze([
  { key: 'deal_events', source: 'deals', target: 'events' },
  { key: 'people_events', source: 'people', target: 'events' },
  { key: 'deal_tasks', source: 'deals', target: 'tasks' },
  { key: 'task_deals', source: 'tasks', target: 'deals' },
  { key: 'people_tasks', source: 'people', target: 'tasks' },
  { key: 'task_events', source: 'tasks', target: 'events' },
  { key: 'task_cases', source: 'tasks', target: 'cases' },
  { key: 'deal_contacts', source: 'deals', target: 'people' },
  { key: 'people_deals', source: 'people', target: 'deals' },
  { key: 'deal_organizations', source: 'deals', target: 'organizations' },
  { key: 'people_organizations', source: 'people', target: 'organizations' },
  { key: 'case_people', source: 'cases', target: 'people' },
  { key: 'case_organizations', source: 'cases', target: 'organizations' },
  { key: 'quote_people', source: 'quotes', target: 'people' },
  { key: 'quote_organizations', source: 'quotes', target: 'organizations' },
  { key: 'quote_deals', source: 'quotes', target: 'deals' },
  { key: 'quote_cases', source: 'quotes', target: 'cases' },
]);

const RELATED_META_KEYS = new Set([
  'relatedTo',
  'relatedContact',
  'relatedDeal',
  'relatedOrg',
  'relatedPeople',
  'relatedCase',
  'relatedQuote',
  'relatedLinks',
  'organizationRef',
  'action',
  'confirmed',
  'override',
  'force',
  'moduleKey',
  'fields',
]);

function normalizeModule(mk = '') {
  const k = String(mk || '').trim().toLowerCase();
  if (k === 'organization' || k === 'org' || k === 'account') return 'organizations';
  if (k === 'person' || k === 'contact') return 'people';
  if (k === 'deal') return 'deals';
  if (k === 'case' || k === 'ticket') return 'cases';
  if (k === 'quote') return 'quotes';
  if (k === 'invoice') return 'invoices';
  if (k === 'task') return 'tasks';
  if (k === 'event' || k === 'meeting') return 'events';
  return k;
}

function asId(value) {
  if (value == null) return '';
  if (typeof value === 'object') {
    if (typeof value.toHexString === 'function') return String(value.toHexString());
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value?.id)) return value.id.toString('hex');
    const nested = value._id ?? value.id ?? value.recordId ?? value.personId ?? value.organizationId ?? null;
    if (nested != null && nested !== value) return asId(nested);
    const str = String(value);
    return !str || str === '[object Object]' ? '' : str.trim();
  }
  return String(value).trim();
}

function isObjectId(value) {
  return OBJECT_ID_RE.test(asId(value));
}

function refOf(moduleKey, id, name) {
  const mk = normalizeModule(moduleKey);
  const rid = asId(id);
  if (!mk || !rid) return null;
  return { moduleKey: mk, id: rid, name: name ? String(name) : undefined };
}

function titleOf(row = {}) {
  if (!row || typeof row !== 'object') return '';
  const person = `${row.first_name || row.firstName || ''} ${row.last_name || row.lastName || ''}`.trim();
  return String(
    row.name
    || row.title
    || row.eventName
    || row.subject
    || row.quoteTitle
    || row.quoteNumber
    || row.invoiceTitle
    || row.invoiceNumber
    || person
    || row.email
    || '',
  ).trim();
}

function injectedModel(ctx, moduleKey) {
  const models = ctx?.deps?.models || {};
  const modelName = MODEL_BY_MODULE[moduleKey];
  return models[moduleKey] || models[modelName] || null;
}

function resolveModel(ctx, moduleKey) {
  const injected = injectedModel(ctx, moduleKey);
  if (injected) return injected;
  try {
    if (mongoose.connection?.readyState !== 1) return null;
  } catch {
    return null;
  }
  try {
    const { resolveModel: catalogModel } = require('../tools/moduleCatalog');
    return catalogModel(moduleKey, ctx.deps);
  } catch {
    return null;
  }
}

function resolveNamedModel(ctx, name, fallbackPath) {
  const models = ctx?.deps?.models || {};
  if (models[name]) return models[name];
  try {
    if (mongoose.connection?.readyState !== 1) return null;
  } catch {
    return null;
  }
  try {
    return require(fallbackPath);
  } catch {
    return null;
  }
}

async function leanOne(model, filter) {
  if (!model || !filter) return null;
  try {
    if (typeof model.findOne === 'function') {
      let q = model.findOne(filter);
      if (q && typeof q.lean === 'function') q = q.lean();
      return await q;
    }
    if (typeof model.find === 'function') {
      let q = model.find(filter);
      if (q && typeof q.limit === 'function') q = q.limit(1);
      if (q && typeof q.lean === 'function') q = q.lean();
      const rows = await q;
      return Array.isArray(rows) ? rows[0] || null : rows || null;
    }
  } catch {
    return null;
  }
  return null;
}

async function leanMany(model, filter, limit = 16) {
  if (!model || !filter || typeof model.find !== 'function') return [];
  try {
    let q = model.find(filter);
    if (q && typeof q.limit === 'function') q = q.limit(limit);
    if (q && typeof q.lean === 'function') q = q.lean();
    const rows = await q;
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function tenantFilter(ctx, moduleKey, id) {
  const filter = { _id: id };
  if (moduleKey !== 'organizations' && ctx.organizationId) {
    filter.organizationId = ctx.organizationId;
  }
  if (moduleKey !== 'organizations') filter.deletedAt = null;
  return filter;
}

async function loadRecord(ctx, moduleKey, id) {
  const mk = normalizeModule(moduleKey);
  const rid = asId(id);
  if (!mk || !rid) return null;
  const model = resolveModel(ctx, mk);
  const row = await leanOne(model, tenantFilter(ctx, mk, rid));
  if (!row) return null;
  try {
    const { loadUser, applyVisibilityFilter, filterReadableRecord } = require('../tools/recordAccess');
    const user = await loadUser(ctx);
    if (user && isObjectId(rid)) {
      const vis = await applyVisibilityFilter(tenantFilter(ctx, mk, rid), ctx, mk);
      const visible = await leanOne(model, vis.filter);
      if (!visible) return null;
      return filterReadableRecord(visible, user, mk);
    }
  } catch {
    /* visibility optional in offline tests */
  }
  return row;
}

function pushUnique(list, seen, ref) {
  if (!ref?.id || !ref.moduleKey) return;
  const key = `${ref.moduleKey}:${ref.id}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push(ref);
}

function emptyGraph() {
  return {
    deal: null,
    org: null,
    contact: null,
    people: [],
    caseRec: null,
    quote: null,
    event: null,
    task: null,
  };
}

function assignGraph(graph, ref) {
  if (!ref) return;
  if (ref.moduleKey === 'deals' && !graph.deal) graph.deal = ref;
  if (ref.moduleKey === 'organizations' && !graph.org) graph.org = ref;
  if (ref.moduleKey === 'people') {
    if (!graph.contact) graph.contact = ref;
    if (!graph.people.some((p) => p.id === ref.id)) graph.people.push(ref);
  }
  if (ref.moduleKey === 'cases' && !graph.caseRec) graph.caseRec = ref;
  if (ref.moduleKey === 'quotes' && !graph.quote) graph.quote = ref;
  if (ref.moduleKey === 'events' && !graph.event) graph.event = ref;
  if (ref.moduleKey === 'tasks' && !graph.task) graph.task = ref;
}

async function namedRef(ctx, moduleKey, id, fallbackName) {
  const row = await loadRecord(ctx, moduleKey, id);
  if (!row && !fallbackName) return refOf(moduleKey, id, fallbackName);
  if (!row) return null;
  return refOf(moduleKey, row._id || id, titleOf(row) || fallbackName);
}

async function expandDeal(ctx, dealRef, graph, seeds, seen) {
  const deal = await loadRecord(ctx, 'deals', dealRef.id);
  if (!deal) {
    assignGraph(graph, dealRef);
    return;
  }
  const named = refOf('deals', deal._id || dealRef.id, titleOf(deal) || dealRef.name);
  assignGraph(graph, named);
  if (deal.contactId) {
    const contact = await namedRef(ctx, 'people', deal.contactId, 'Primary contact');
    if (contact) {
      assignGraph(graph, contact);
      pushUnique(seeds, seen, contact);
    }
  }
  for (const row of deal.dealPeople || []) {
    if (!row?.personId || row.isActive === false) continue;
    const person = await namedRef(ctx, 'people', row.personId, row.role || 'Deal contact');
    if (person) {
      assignGraph(graph, person);
      pushUnique(seeds, seen, person);
    }
  }
  if (deal.accountId) {
    const org = await namedRef(ctx, 'organizations', deal.accountId, 'Account');
    if (org) {
      assignGraph(graph, org);
      pushUnique(seeds, seen, org);
    }
  }
  for (const row of deal.dealOrganizations || []) {
    if (!row?.organizationId || row.isActive === false) continue;
    const org = await namedRef(ctx, 'organizations', row.organizationId, row.role || 'Deal account');
    if (org) {
      assignGraph(graph, org);
      pushUnique(seeds, seen, org);
    }
  }
}

async function expandPerson(ctx, personRef, graph, seeds, seen) {
  const person = await loadRecord(ctx, 'people', personRef.id);
  const named = person
    ? refOf('people', person._id || personRef.id, titleOf(person) || personRef.name)
    : personRef;
  assignGraph(graph, named);
  if (person?.organization) {
    const org = await namedRef(ctx, 'organizations', person.organization, 'Organization');
    if (org) {
      assignGraph(graph, org);
      pushUnique(seeds, seen, org);
    }
  }
  if (!graph.deal) {
    const Deal = resolveModel(ctx, 'deals');
    const deals = await leanMany(Deal, {
      organizationId: ctx.organizationId,
      deletedAt: null,
      $or: [
        { contactId: personRef.id },
        { 'dealPeople.personId': personRef.id },
      ],
    }, 3);
    if (deals.length === 1) {
      const deal = refOf('deals', deals[0]._id, titleOf(deals[0]));
      assignGraph(graph, deal);
      pushUnique(seeds, seen, deal);
    }
  }
}

async function expandOrg(ctx, orgRef, graph, seeds, seen) {
  const org = await loadRecord(ctx, 'organizations', orgRef.id);
  assignGraph(graph, org ? refOf('organizations', org._id || orgRef.id, titleOf(org) || orgRef.name) : orgRef);
  if (!graph.deal) {
    const Deal = resolveModel(ctx, 'deals');
    const deals = await leanMany(Deal, {
      organizationId: ctx.organizationId,
      deletedAt: null,
      $or: [
        { accountId: orgRef.id },
        { 'dealOrganizations.organizationId': orgRef.id },
      ],
    }, 3);
    if (deals.length === 1) {
      const deal = refOf('deals', deals[0]._id, titleOf(deals[0]));
      assignGraph(graph, deal);
      pushUnique(seeds, seen, deal);
    }
  }
  if (!graph.contact) {
    const People = resolveModel(ctx, 'people');
    const people = await leanMany(People, {
      organizationId: ctx.organizationId,
      deletedAt: null,
      organization: orgRef.id,
    }, 3);
    if (people.length === 1) {
      const contact = refOf('people', people[0]._id, titleOf(people[0]));
      assignGraph(graph, contact);
      pushUnique(seeds, seen, contact);
    }
  }
}

async function expandCase(ctx, caseRef, graph, seeds, seen) {
  const row = await loadRecord(ctx, 'cases', caseRef.id);
  assignGraph(graph, row ? refOf('cases', row._id || caseRef.id, titleOf(row) || caseRef.name) : caseRef);
  if (row?.contactId) {
    const contact = await namedRef(ctx, 'people', row.contactId, 'Case contact');
    if (contact) {
      assignGraph(graph, contact);
      pushUnique(seeds, seen, contact);
    }
  }
  if (row?.organizationRefId) {
    const org = await namedRef(ctx, 'organizations', row.organizationRefId, 'Case account');
    if (org) {
      assignGraph(graph, org);
      pushUnique(seeds, seen, org);
    }
  }
}

async function expandQuoteLike(ctx, moduleKey, recRef, graph, seeds, seen) {
  const row = await loadRecord(ctx, moduleKey, recRef.id);
  assignGraph(graph, recRef);
  if (moduleKey === 'quotes') graph.quote = recRef;
  if (row?.dealId) {
    const deal = await namedRef(ctx, 'deals', row.dealId, 'Linked deal');
    if (deal) {
      assignGraph(graph, deal);
      pushUnique(seeds, seen, deal);
    }
  }
  if (row?.contactId) {
    const contact = await namedRef(ctx, 'people', row.contactId, 'Contact');
    if (contact) {
      assignGraph(graph, contact);
      pushUnique(seeds, seen, contact);
    }
  }
  if (row?.organizationRefId) {
    const org = await namedRef(ctx, 'organizations', row.organizationRefId, 'Account');
    if (org) {
      assignGraph(graph, org);
      pushUnique(seeds, seen, org);
    }
  }
  if (row?.caseId) {
    const caseRec = await namedRef(ctx, 'cases', row.caseId, 'Linked case');
    if (caseRec) {
      assignGraph(graph, caseRec);
      pushUnique(seeds, seen, caseRec);
    }
  }
}

async function expandEvent(ctx, eventRef, graph, seeds, seen) {
  const row = await loadRecord(ctx, 'events', eventRef.id);
  assignGraph(graph, row ? refOf('events', row._id || eventRef.id, titleOf(row) || eventRef.name) : eventRef);
  if (row?.relatedToId) {
    const org = await namedRef(ctx, 'organizations', row.relatedToId, 'Related org');
    if (org) {
      assignGraph(graph, org);
      pushUnique(seeds, seen, org);
    }
  }
  await expandFromLinks(ctx, 'events', eventRef.id, graph, seeds, seen);
}

async function expandTask(ctx, taskRef, graph, seeds, seen) {
  const row = await loadRecord(ctx, 'tasks', taskRef.id);
  assignGraph(graph, row ? refOf('tasks', row._id || taskRef.id, titleOf(row) || taskRef.name) : taskRef);
  const relatedType = String(row?.relatedTo?.type || '').toLowerCase();
  const relatedId = asId(row?.relatedTo?.id);
  if (relatedId) {
    const mk = relatedType === 'contact' ? 'people'
      : relatedType === 'deal' ? 'deals'
        : relatedType === 'organization' ? 'organizations'
          : '';
    if (mk) {
      const related = await namedRef(ctx, mk, relatedId, relatedType);
      if (related) {
        assignGraph(graph, related);
        pushUnique(seeds, seen, related);
      }
    }
  }
  await expandFromLinks(ctx, 'tasks', taskRef.id, graph, seeds, seen);
}

async function expandFromLinks(ctx, moduleKey, recordId, graph, seeds, seen) {
  const RI = resolveNamedModel(ctx, 'RelationshipInstance', '../../../models/RelationshipInstance');
  if (!RI || !ctx.organizationId) return;
  const rows = await leanMany(RI, {
    organizationId: ctx.organizationId,
    $or: [
      { 'source.moduleKey': moduleKey, 'source.recordId': recordId },
      { 'target.moduleKey': moduleKey, 'target.recordId': recordId },
    ],
  }, 24);
  for (const row of rows) {
    const sourceMod = normalizeModule(row?.source?.moduleKey);
    const targetMod = normalizeModule(row?.target?.moduleKey);
    const otherMod = sourceMod === moduleKey ? targetMod : sourceMod;
    const otherId = sourceMod === moduleKey ? row?.target?.recordId : row?.source?.recordId;
    if (!otherMod || !otherId) continue;
    const related = await namedRef(ctx, otherMod, otherId);
    if (related) {
      assignGraph(graph, related);
      pushUnique(seeds, seen, related);
    }
  }
}

function collectPayloadSeeds(payload = {}) {
  const seeds = [];
  const seen = new Set();
  const add = (moduleKey, value, name) => {
    if (!value) return;
    if (typeof value === 'object') {
      const ref = refOf(value.moduleKey || value.kind || moduleKey, value.id || value._id || value.recordId, value.name || value.title || name);
      pushUnique(seeds, seen, ref);
      return;
    }
    pushUnique(seeds, seen, refOf(moduleKey, value, name));
  };

  add(payload.relatedTo?.moduleKey || payload.relatedTo?.kind, payload.relatedTo);
  add('people', payload.relatedContact);
  add('deals', payload.relatedDeal);
  add('organizations', payload.relatedOrg || payload.organizationRef);
  add('cases', payload.relatedCase);
  add('quotes', payload.relatedQuote);
  for (const person of payload.relatedPeople || []) add('people', person);

  const fields = payload.fields && typeof payload.fields === 'object' ? payload.fields : payload;
  add('people', fields.contactId || fields.relatedContact);
  add('deals', fields.dealId || fields.relatedDeal);
  add('organizations', fields.accountId || fields.organizationRefId || fields.organization || fields.relatedToId);
  add('cases', fields.caseId);
  if (fields.relatedTo && typeof fields.relatedTo === 'object') {
    const type = String(fields.relatedTo.type || fields.relatedTo.moduleKey || '').toLowerCase();
    const mk = type === 'contact' ? 'people' : type === 'deal' ? 'deals' : type === 'organization' ? 'organizations' : type;
    add(mk, fields.relatedTo.id || fields.relatedTo);
  }
  return { seeds, seen };
}

function collectFocusSeed(ctx, seeds, seen) {
  const focus = ctx?.focus;
  const id = asId(focus?.id || focus?.recordId);
  const mk = normalizeModule(focus?.moduleKey || focus?.kind);
  if (!id || !mk || /^pending:/i.test(id)) return;
  pushUnique(seeds, seen, refOf(mk, id, focus?.name));
  const related = Array.isArray(ctx?.situation?.related) ? ctx.situation.related : [];
  for (const row of related) {
    pushUnique(seeds, seen, refOf(row.moduleKey, row.id || row.recordId, row.title || row.name));
  }
}

async function buildGraph(ctx, payload) {
  const { seeds, seen } = collectPayloadSeeds(payload);
  collectFocusSeed(ctx, seeds, seen);
  const graph = emptyGraph();
  const queue = [...seeds];
  const expanded = new Set();
  while (queue.length) {
    const seed = queue.shift();
    const key = `${seed.moduleKey}:${seed.id}`;
    if (expanded.has(key)) continue;
    expanded.add(key);
    assignGraph(graph, seed);
    const before = seeds.length;
    if (seed.moduleKey === 'deals') await expandDeal(ctx, seed, graph, seeds, seen);
    else if (seed.moduleKey === 'people') await expandPerson(ctx, seed, graph, seeds, seen);
    else if (seed.moduleKey === 'organizations') await expandOrg(ctx, seed, graph, seeds, seen);
    else if (seed.moduleKey === 'cases') await expandCase(ctx, seed, graph, seeds, seen);
    else if (seed.moduleKey === 'quotes' || seed.moduleKey === 'invoices') {
      await expandQuoteLike(ctx, seed.moduleKey, seed, graph, seeds, seen);
    } else if (seed.moduleKey === 'events') await expandEvent(ctx, seed, graph, seeds, seen);
    else if (seed.moduleKey === 'tasks') await expandTask(ctx, seed, graph, seeds, seen);
    for (let i = before; i < seeds.length; i += 1) queue.push(seeds[i]);
  }
  return graph;
}

function specFor(moduleA, moduleB) {
  return LINK_SPECS.filter((spec) => (
    (spec.source === moduleA && spec.target === moduleB)
    || (spec.source === moduleB && spec.target === moduleA)
  ));
}

function linksForCreate(moduleKey, graph) {
  const links = [];
  const add = (other) => {
    if (!other?.id) return;
    for (const spec of specFor(moduleKey, other.moduleKey)) {
      links.push({
        relationshipKey: spec.key,
        sourceModule: spec.source,
        targetModule: spec.target,
        otherModule: other.moduleKey,
        otherId: other.id,
        otherName: other.name || null,
      });
    }
  };
  if (graph.deal && graph.deal.moduleKey !== moduleKey) add(graph.deal);
  if (graph.org && graph.org.moduleKey !== moduleKey) add(graph.org);
  for (const person of graph.people) {
    if (person.moduleKey !== moduleKey) add(person);
  }
  if (graph.caseRec && graph.caseRec.moduleKey !== moduleKey) add(graph.caseRec);
  if (graph.quote && graph.quote.moduleKey !== moduleKey) add(graph.quote);
  if (graph.event && graph.event.moduleKey !== moduleKey) add(graph.event);
  if (graph.task && graph.task.moduleKey !== moduleKey) add(graph.task);
  return links;
}

function applyFields(moduleKey, fields, graph) {
  const next = { ...(fields || {}) };
  const setIfEmpty = (key, value) => {
    if (value == null || value === '') return;
    if (next[key] == null || next[key] === '') next[key] = value;
  };
  if (moduleKey === 'events') {
    if (graph.org) setIfEmpty('relatedToId', graph.org.id);
  } else if (moduleKey === 'tasks') {
    if (!next.relatedTo || next.relatedTo.type === 'none' || !next.relatedTo.id) {
      if (graph.deal) next.relatedTo = { type: 'deal', id: graph.deal.id };
      else if (graph.contact) next.relatedTo = { type: 'contact', id: graph.contact.id };
      else if (graph.org) next.relatedTo = { type: 'organization', id: graph.org.id };
    }
  } else if (moduleKey === 'cases') {
    if (graph.contact) setIfEmpty('contactId', graph.contact.id);
    if (graph.org) setIfEmpty('organizationRefId', graph.org.id);
  } else if (moduleKey === 'deals') {
    if (graph.contact) setIfEmpty('contactId', graph.contact.id);
    if (graph.org) setIfEmpty('accountId', graph.org.id);
    if (graph.people.length && !Array.isArray(next.dealPeople)) {
      next.dealPeople = graph.people.map((p, index) => ({
        personId: p.id,
        role: 'other',
        isPrimary: index === 0,
        isActive: true,
      }));
    }
    if (graph.org && !Array.isArray(next.dealOrganizations)) {
      next.dealOrganizations = [{ organizationId: graph.org.id, role: 'customer', isPrimary: true, isActive: true }];
    }
  } else if (moduleKey === 'people') {
    if (graph.org) setIfEmpty('organization', graph.org.id);
  } else if (moduleKey === 'quotes' || moduleKey === 'invoices') {
    if (graph.deal) setIfEmpty('dealId', graph.deal.id);
    if (graph.contact) setIfEmpty('contactId', graph.contact.id);
    if (graph.org) setIfEmpty('organizationRefId', graph.org.id);
    if (graph.caseRec) setIfEmpty('caseId', graph.caseRec.id);
  }
  return next;
}

function snapshotFromGraph(moduleKey, graph) {
  let relatedTo = graph.org || graph.deal || graph.contact || null;
  if (moduleKey === 'events') relatedTo = graph.org || null;
  if (moduleKey === 'tasks') relatedTo = graph.deal || graph.contact || graph.org || null;
  if (moduleKey === 'cases') relatedTo = graph.contact || graph.org || graph.deal || null;
  return {
    relatedTo,
    relatedDeal: graph.deal,
    relatedContact: graph.contact,
    relatedOrg: graph.org,
    relatedPeople: graph.people,
    relatedCase: graph.caseRec,
    relatedQuote: graph.quote,
  };
}

async function fillCreateRelated({ moduleKey, payload = {}, ctx = {} } = {}) {
  const mk = normalizeModule(moduleKey || payload.moduleKey);
  try {
    const graph = await buildGraph(ctx, payload);
    const fields = applyFields(mk, payload.fields && typeof payload.fields === 'object' ? payload.fields : {}, graph);
    const snap = snapshotFromGraph(mk, graph);
    const payloadRelatedMod = normalizeModule(payload.relatedTo?.moduleKey || payload.relatedTo?.kind);
    const keepPayloadRelated = payload.relatedTo?.id && (
      mk === 'tasks'
      || mk === 'cases'
      || payloadRelatedMod === 'organizations'
    );
    return {
      moduleKey: mk,
      graph,
      fields,
      relatedLinks: linksForCreate(mk, graph),
      ...snap,
      relatedTo: keepPayloadRelated ? payload.relatedTo : (snap.relatedTo || payload.relatedTo || null),
      relatedContact: payload.relatedContact?.id ? payload.relatedContact : snap.relatedContact,
      relatedDeal: payload.relatedDeal?.id ? payload.relatedDeal : snap.relatedDeal,
    };
  } catch {
    return {
      moduleKey: mk,
      graph: emptyGraph(),
      fields: payload.fields && typeof payload.fields === 'object' ? payload.fields : {},
      relatedLinks: [],
      relatedTo: payload.relatedTo || null,
      relatedDeal: payload.relatedDeal || null,
      relatedContact: payload.relatedContact || null,
      relatedOrg: payload.relatedOrg || null,
      relatedPeople: payload.relatedPeople || [],
      relatedCase: payload.relatedCase || null,
      relatedQuote: payload.relatedQuote || null,
    };
  }
}

function mergeFilledPayload(payload = {}, filled = {}) {
  return {
    ...payload,
    relatedTo: filled.relatedTo || payload.relatedTo || null,
    relatedContact: filled.relatedContact || payload.relatedContact || null,
    relatedDeal: filled.relatedDeal || payload.relatedDeal || null,
    relatedOrg: filled.relatedOrg || payload.relatedOrg || null,
    relatedPeople: filled.relatedPeople || payload.relatedPeople || [],
    relatedCase: filled.relatedCase || payload.relatedCase || null,
    relatedQuote: filled.relatedQuote || payload.relatedQuote || null,
    relatedLinks: filled.relatedLinks || payload.relatedLinks || [],
  };
}

function stripRelatedMeta(fields = {}) {
  const out = {};
  for (const [key, value] of Object.entries(fields || {})) {
    if (RELATED_META_KEYS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

async function definitionFor(ctx, relationshipKey) {
  const RelDef = resolveNamedModel(ctx, 'RelationshipDefinition', '../../../models/RelationshipDefinition');
  if (!RelDef) return null;
  return leanOne(RelDef, { relationshipKey, enabled: true });
}

async function upsertLink({ ctx, relationshipKey, source, target }) {
  if (!ctx.organizationId || !isObjectId(source.recordId) || !isObjectId(target.recordId)) return null;
  const RI = resolveNamedModel(ctx, 'RelationshipInstance', '../../../models/RelationshipInstance');
  if (!RI) return null;
  const def = await definitionFor(ctx, relationshipKey);
  let normalizedSource = { ...source };
  let normalizedTarget = { ...target };
  if (def?.source?.moduleKey && def?.target?.moduleKey) {
    if (def.source.moduleKey === target.moduleKey && def.target.moduleKey === source.moduleKey) {
      normalizedSource = { ...target, appKey: def.source.appKey, moduleKey: def.source.moduleKey };
      normalizedTarget = { ...source, appKey: def.target.appKey, moduleKey: def.target.moduleKey };
    } else {
      normalizedSource = { ...source, appKey: def.source.appKey, moduleKey: def.source.moduleKey };
      normalizedTarget = { ...target, appKey: def.target.appKey, moduleKey: def.target.moduleKey };
    }
  }
  const query = {
    organizationId: ctx.organizationId,
    relationshipKey,
    'source.appKey': normalizedSource.appKey,
    'source.moduleKey': normalizedSource.moduleKey,
    'source.recordId': normalizedSource.recordId,
    'target.appKey': normalizedTarget.appKey,
    'target.moduleKey': normalizedTarget.moduleKey,
    'target.recordId': normalizedTarget.recordId,
  };
  const existing = await leanOne(RI, query);
  if (existing) return existing;
  if (typeof RI.create !== 'function') return null;
  try {
    return await RI.create({
      organizationId: ctx.organizationId,
      relationshipKey,
      source: normalizedSource,
      target: normalizedTarget,
      createdBy: ctx.userId || null,
    });
  } catch {
    return null;
  }
}

async function applyCreateRelated({ moduleKey, recordId, filled = {}, ctx = {} } = {}) {
  const mk = normalizeModule(moduleKey);
  const rid = asId(recordId);
  if (!mk || !rid) return { linked: 0 };
  const graph = filled.graph || emptyGraph();
  if (!filled.graph) {
    if (filled.relatedDeal) assignGraph(graph, filled.relatedDeal);
    if (filled.relatedOrg) assignGraph(graph, filled.relatedOrg);
    if (filled.relatedContact) assignGraph(graph, filled.relatedContact);
    for (const person of filled.relatedPeople || []) assignGraph(graph, person);
    if (filled.relatedCase) assignGraph(graph, filled.relatedCase);
  }
  const links = Array.isArray(filled.relatedLinks) && filled.relatedLinks.length
    ? filled.relatedLinks
    : linksForCreate(mk, graph);
  let linked = 0;
  for (const link of links) {
    const otherId = asId(link.otherId);
    if (!otherId) continue;
    const sourceModule = link.sourceModule;
    const targetModule = link.targetModule;
    const createdIsSource = sourceModule === mk;
    const source = {
      appKey: APP_BY_MODULE[sourceModule] || 'platform',
      moduleKey: sourceModule,
      recordId: createdIsSource ? rid : otherId,
    };
    const target = {
      appKey: APP_BY_MODULE[targetModule] || 'platform',
      moduleKey: targetModule,
      recordId: createdIsSource ? otherId : rid,
    };
    const row = await upsertLink({ ctx, relationshipKey: link.relationshipKey, source, target });
    if (row) linked += 1;
  }

  if (mk === 'deals') {
    try {
      const Deal = resolveModel(ctx, 'deals');
      const dealDoc = await leanOne(Deal, tenantFilter(ctx, 'deals', rid));
      if (dealDoc) {
        const { syncDealRelationshipInstances } = require('../../dealRelationshipInstanceSync');
        await syncDealRelationshipInstances({
          organizationId: ctx.organizationId,
          dealDoc,
          createdBy: ctx.userId || null,
          peopleMode: 'merge',
          organizationsMode: 'merge',
        });
      }
    } catch {
      /* non-blocking */
    }
  }

  if (mk === 'organizations' && graph.contact?.id && isObjectId(rid) && isObjectId(graph.contact.id)) {
    await upsertLink({
      ctx,
      relationshipKey: 'people_organizations',
      source: { appKey: 'sales', moduleKey: 'people', recordId: graph.contact.id },
      target: { appKey: 'sales', moduleKey: 'organizations', recordId: rid },
    });
    try {
      const People = resolveModel(ctx, 'people');
      const person = await leanOne(People, tenantFilter(ctx, 'people', graph.contact.id));
      if (person && !person.organization && typeof People.updateOne === 'function') {
        await People.updateOne(
          tenantFilter(ctx, 'people', graph.contact.id),
          { $set: { organization: rid } },
        );
      }
    } catch {
      /* non-blocking */
    }
  }

  if (mk === 'people' && graph.deal?.id) {
    await upsertLink({
      ctx,
      relationshipKey: 'deal_contacts',
      source: { appKey: 'sales', moduleKey: 'deals', recordId: graph.deal.id },
      target: { appKey: 'sales', moduleKey: 'people', recordId: rid },
    });
  }

  return { linked };
}

module.exports = {
  fillCreateRelated,
  applyCreateRelated,
  mergeFilledPayload,
  stripRelatedMeta,
  normalizeModule,
};
