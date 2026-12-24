import { describe, expect, it } from 'vitest';
import {
  renderEmailMessageBody,
  unwrapPlainTextUrls
} from '@/utils/emailMessageBody';

describe('emailMessageBody', () => {
  it('turns plain-text URLs into anchors', () => {
    const html = renderEmailMessageBody('Confirm here:\nhttps://mail-settings.google.com/mail/vf-ABC');
    expect(html).toContain('<a href="https://mail-settings.google.com/mail/vf-ABC"');
    expect(html).toContain('target="_blank"');
  });

  it('rejoins wrapped confirmation URLs before linking', () => {
    const wrapped = [
      'https://mail-settings.google.com/mail/vf-',
      '%5BANGjdJ8dN5WcPr5ATPs5D2ADt0LyJaJlZWgaPGnhnJqJFxZ-',
      'BHXyTfMsULupXMZpBI70'
    ].join('\n');
    expect(unwrapPlainTextUrls(wrapped)).toBe(
      'https://mail-settings.google.com/mail/vf-%5BANGjdJ8dN5WcPr5ATPs5D2ADt0LyJaJlZWgaPGnhnJqJFxZ-BHXyTfMsULupXMZpBI70'
    );
    const html = renderEmailMessageBody(wrapped);
    expect(html).toContain(
      'href="https://mail-settings.google.com/mail/vf-%5BANGjdJ8dN5WcPr5ATPs5D2ADt0LyJaJlZWgaPGnhnJqJFxZ-BHXyTfMsULupXMZpBI70"'
    );
  });

  it('linkifies bare URLs in HTML without rewriting existing anchors', () => {
    const html = renderEmailMessageBody(
      '<p>See https://example.com/docs and <a href="https://example.com/keep">keep</a></p>'
    );
    expect(html).toContain('<a href="https://example.com/docs"');
    expect(html).toContain('<a href="https://example.com/keep">keep</a>');
    expect(html.match(/<a /g)?.length).toBe(2);
  });
});
