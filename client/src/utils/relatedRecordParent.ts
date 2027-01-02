/**
 * Creating a record from another record's page: which lookup on the new record holds the parent.
 * Explicit on purpose. A module can have several lookups to the same target
 * (tenant organizationId, logistics partner), so the field cannot be inferred from its target.
 */
const PARENT_LOOKUP_FIELDS: Record<string, Record<string, string>> = {
  people: { organizations: 'organization' },
  deals: { organizations: 'accountId', people: 'contactId' },
  quotes: { organizations: 'organizationRefId', people: 'contactId', deals: 'dealId' },
  cases: { organizations: 'organizationRefId', people: 'contactId' },
  items: { organizations: 'vendor' },
};

/** Tasks hold their parent as relatedTo { type, id }. */
const TASK_RELATED_TYPES: Record<string, string> = {
  organizations: 'organization',
  people: 'contact',
  deals: 'deal',
  projects: 'project',
};

type RecordLike = Record<string, unknown>;

interface ParentRef {
  moduleKey: string;
  id: unknown;
  name?: string;
}

const toKey = (value: unknown): string => String(value ?? '').trim().toLowerCase();

const isRecordLike = (value: unknown): value is RecordLike =>
  value != null && typeof value === 'object' && !Array.isArray(value);

const toId = (value: unknown): string =>
  String((isRecordLike(value) ? value._id ?? value.id : value) ?? '').trim();

/** Create-form initialData with the parent record selected. Empty when the module has no parent lookup. */
export function buildParentInitialData(childModuleKey: string, parent: ParentRef): RecordLike {
  const child = toKey(childModuleKey);
  const parentModule = toKey(parent.moduleKey);
  const id = toId(parent.id);
  if (!id) return {};

  if (child === 'tasks') {
    const type = TASK_RELATED_TYPES[parentModule];
    return type ? { relatedTo: { type, id } } : {};
  }

  const fieldKey = PARENT_LOOKUP_FIELDS[child]?.[parentModule];
  if (!fieldKey) return {};
  // Populated shape, so the lookup shows the name before its options load.
  return { [fieldKey]: parent.name ? { _id: id, name: parent.name } : id };
}

function savedParentIds(child: string, parentModule: string, saved: RecordLike): string[] {
  if (child === 'tasks') {
    const relatedTo = isRecordLike(saved.relatedTo) ? saved.relatedTo : {};
    const id = toId(relatedTo.id);
    if (!id || !TASK_RELATED_TYPES[parentModule]) return [];
    return [relatedTo.type === TASK_RELATED_TYPES[parentModule] ? id : `${String(relatedTo.type)}:${id}`];
  }

  // Deals store their organizations and people as role rows.
  if (child === 'deals') {
    const [rows, idKey] =
      parentModule === 'organizations'
        ? [saved.dealOrganizations, 'organizationId']
        : parentModule === 'people'
          ? [saved.dealPeople, 'personId']
          : [null, ''];
    if (Array.isArray(rows) && rows.length > 0) {
      return rows
        .filter((row): row is RecordLike => isRecordLike(row) && row.isActive !== false)
        .map((row) => toId(row[idKey]))
        .filter(Boolean);
    }
  }

  const fieldKey = PARENT_LOOKUP_FIELDS[child]?.[parentModule];
  const id = fieldKey ? toId(saved[fieldKey]) : '';
  return id ? [id] : [];
}

/** True when the user swapped the prefilled parent for another record before saving. */
export function wasParentReplaced(childModuleKey: string, parent: ParentRef, saved: RecordLike): boolean {
  const ids = savedParentIds(toKey(childModuleKey), toKey(parent.moduleKey), saved);
  return ids.length > 0 && !ids.includes(toId(parent.id));
}
