import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/apiBase', () => ({
  getApiUrlForFetch: (url: string) => url
}));

vi.mock('@/stores/authRegistry', () => ({
  useAuthStore: () => ({ user: { token: 'test-token' } })
}));

import {
  deleteOrphanSessionUploads,
  extractInlineUploadImageUrls,
  isManagedInlineUploadRef,
  managedUploadIdentity
} from '@/utils/inlineUploadStorage';

const STORAGE_KEY =
  'uploads/6b1ed7ac06e86d339fd57a46/general/1797960571420-865e87c1-610f-4661-87a3-f0a9d28144ff-image.png';
const RELATIVE_UPLOAD_URL =
  `/api/files/download?storagePath=${encodeURIComponent(`oci:${STORAGE_KEY}`)}&disposition=inline&fileName=image.png&contentType=image%2Fpng`;
const ABSOLUTE_DISPLAY_URL =
  `https://api.example.com${RELATIVE_UPLOAD_URL}&token=abc123`;

describe('inlineUploadStorage managed refs', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('treats split-origin display URLs as the same managed upload as the session URL', () => {
    expect(isManagedInlineUploadRef(RELATIVE_UPLOAD_URL)).toBe(true);
    expect(isManagedInlineUploadRef(ABSOLUTE_DISPLAY_URL)).toBe(true);
    expect(managedUploadIdentity(RELATIVE_UPLOAD_URL)).toBe(`oci:${STORAGE_KEY}`);
    expect(managedUploadIdentity(ABSOLUTE_DISPLAY_URL)).toBe(`oci:${STORAGE_KEY}`);
  });

  it('extracts canonical identities from saved HTML that kept absolute image URLs', () => {
    const html = `<p><img src="${ABSOLUTE_DISPLAY_URL.replace(/&/g, '&amp;')}" alt="image.png"></p>`;
    expect(extractInlineUploadImageUrls(html)).toEqual([`oci:${STORAGE_KEY}`]);
  });

  it('does not delete a session upload that is still present as an absolute display URL', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const html = `<p><img src="${ABSOLUTE_DISPLAY_URL}" alt="image.png"></p>`;
    await deleteOrphanSessionUploads([RELATIVE_UPLOAD_URL], html);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deletes a session upload that is no longer present in saved HTML', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true })
    });
    vi.stubGlobal('fetch', fetchMock);

    await deleteOrphanSessionUploads([RELATIVE_UPLOAD_URL], '<p>saved without image</p>');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.url).toBe(`oci:${STORAGE_KEY}`);
  });
});
