import { getApiUrlForFetch } from '@/config/apiBase';
import { useAuthStore } from '@/stores/authRegistry';

const IMG_SRC_PATTERN = /<img\b[^>]*?\ssrc=(["'])([^"']+)\1/gi;

function authHeaders(): Record<string, string> {
  const authStore = useAuthStore();
  const token = authStore.user?.token;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function decodeAttrAmpersands(value: string): string {
  return String(value || '').replace(/&amp;/gi, '&');
}

function toPathAndQuery(value: string): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    try {
      const parsed = new URL(raw);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return '';
    }
  }
  return raw;
}

function normalizeOciUploadsPath(storagePath: string): string | null {
  const raw = String(storagePath || '').trim();
  if (!raw) return null;
  if (raw.startsWith('oci:uploads/')) return raw;
  if (raw.startsWith('uploads/')) return `oci:${raw}`;
  return null;
}

/** Canonical object identity for a managed inline upload reference. */
export function managedUploadIdentity(value: string): string | null {
  const pathAndQuery = toPathAndQuery(decodeAttrAmpersands(value));
  if (!pathAndQuery) return null;

  if (pathAndQuery.startsWith('oci:uploads/') || pathAndQuery.startsWith('uploads/')) {
    return normalizeOciUploadsPath(pathAndQuery.split('?')[0] || '');
  }

  if (pathAndQuery.startsWith('/api/uploads/')) {
    return pathAndQuery.split('?')[0] || null;
  }

  if (!pathAndQuery.startsWith('/api/files/download')) return null;

  try {
    const parsed = new URL(pathAndQuery, 'http://local');
    return normalizeOciUploadsPath(parsed.searchParams.get('storagePath') || '');
  } catch {
    return null;
  }
}

/** Extract managed inline upload identities from rich HTML (img src). */
export function extractInlineUploadImageUrls(html: string): string[] {
  const str = String(html || '');
  if (!str.includes('<img')) return [];

  const urls = new Set<string>();
  const pattern = new RegExp(IMG_SRC_PATTERN);
  let match = pattern.exec(str);
  while (match) {
    const src = match[2];
    const identity = src ? managedUploadIdentity(src) : null;
    if (identity) urls.add(identity);
    match = pattern.exec(str);
  }
  return [...urls];
}

export function isManagedInlineUploadRef(value: string): boolean {
  return Boolean(managedUploadIdentity(value));
}

export async function deleteInlineUpload(urlOrStoragePath: string): Promise<void> {
  const identity = managedUploadIdentity(urlOrStoragePath);
  if (!identity) return;

  const res = await fetch(getApiUrlForFetch('/api/upload'), {
    method: 'DELETE',
    headers: authHeaders(),
    body: JSON.stringify({ url: identity })
  });

  const result = await res.json().catch(() => ({}));
  if (!res.ok || !result.success) {
    throw new Error(result.message || 'Failed to delete upload');
  }
}

export async function deleteRemovedInlineUploads(beforeHtml: string, afterHtml: string): Promise<void> {
  const before = extractInlineUploadImageUrls(beforeHtml);
  const after = new Set(extractInlineUploadImageUrls(afterHtml));
  const removed = before.filter((url) => !after.has(url));
  await Promise.all(removed.map((url) => deleteInlineUpload(url).catch(() => undefined)));
}

export async function deleteOrphanSessionUploads(
  sessionUrls: string[],
  keptHtml: string
): Promise<void> {
  const kept = new Set(extractInlineUploadImageUrls(keptHtml));
  const orphans = sessionUrls.filter((url) => {
    const identity = managedUploadIdentity(url);
    return identity !== null && !kept.has(identity);
  });
  await Promise.all(orphans.map((url) => deleteInlineUpload(url).catch(() => undefined)));
}
