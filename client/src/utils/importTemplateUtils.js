import { importModuleKeyForEntityType } from './importMappingTemplate';

/** Recommended CSV column headers per import entity (API field keys). */
const RECOMMENDED_HEADERS = {
  Contacts: ['first_name', 'last_name', 'email', 'phone', 'company', 'sales_type', 'source'],
  Deals: ['name', 'amount', 'stage', 'status', 'expected_close_date'],
  Tasks: ['title', 'description', 'status', 'priority', 'due_date'],
  Organizations: ['name', 'industry', 'website', 'phone', 'email'],
  Cases: ['title', 'description', 'caseType', 'priority', 'status', 'contactId', 'organizationRefId', 'assignedTo'],
  Items: ['item_name', 'item_type', 'categoryId', 'description', 'unit_of_measure', 'selling_price', 'cost_price', 'tax_type', 'tax_percentage', 'vendor'],
};

/**
 * Build a minimal CSV template string for the given entity and available fields.
 * @param {string} entityType
 * @param {{ value: string, label?: string, required?: boolean }[]} fields
 */
export function buildImportTemplateCsv(entityType, fields = []) {
  const fieldKeys = new Set(fields.map((f) => f.value));
  const requiredKeys = fields.filter((f) => f.required).map((f) => f.value);
  const recommended = (RECOMMENDED_HEADERS[entityType] || []).filter((key) => fieldKeys.has(key));
  const requiredInRecommended = recommended.filter((key) => requiredKeys.includes(key));
  const headers = requiredInRecommended.length > 0
    ? [...new Set([...requiredInRecommended, ...recommended])]
    : requiredKeys.length > 0
      ? requiredKeys
      : recommended.length > 0
        ? recommended
        : fields.slice(0, 8).map((f) => f.value);
  if (!headers.length) return 'column_1,column_2\n';
  return `${headers.join(',')}\n`;
}

/**
 * Trigger a browser download of a CSV import template.
 * @param {string} entityType
 * @param {{ value: string, label: string }[]} fields
 */
export function downloadImportTemplate(entityType, fields = []) {
  const csv = buildImportTemplateCsv(entityType, fields);
  const slug = importModuleKeyForEntityType(entityType) || 'import';
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug}_import_template.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Format byte size for display in the upload step.
 * @param {number} bytes
 */
export function formatImportFileSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
