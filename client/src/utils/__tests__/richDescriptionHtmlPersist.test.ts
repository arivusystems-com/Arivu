import { describe, expect, it } from 'vitest';
import { stripDescriptionImageAuthTokens } from '@/utils/richDescriptionHtml';

describe('stripDescriptionImageAuthTokens', () => {
  it('persists relative token-free download URLs from split-origin display srcs', () => {
    const html =
      '<p><img src="https://api.example.com/api/files/download?storagePath=oci%3Auploads%2Forg%2Fgeneral%2Fimage.png&amp;disposition=inline&amp;token=secret" alt="image.png"></p>';

    expect(stripDescriptionImageAuthTokens(html)).toBe(
      '<p><img src="/api/files/download?storagePath=oci%3Auploads%2Forg%2Fgeneral%2Fimage.png&amp;disposition=inline" alt="image.png"></p>'
    );
  });

  it('leaves already persisted relative download URLs unchanged', () => {
    const html =
      '<p><img src="/api/files/download?storagePath=oci%3Auploads%2Forg%2Fgeneral%2Fimage.png&amp;disposition=inline" alt="image.png"></p>';

    expect(stripDescriptionImageAuthTokens(html)).toBe(html);
  });
});
