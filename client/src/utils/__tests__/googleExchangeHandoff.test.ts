import { describe, expect, it } from 'vitest';
import { createGoogleExchangeHandoff } from '../googleExchangeHandoff';

describe('google exchange handoff', () => {
  it('removes gx synchronously and leaves ld_session in the hash', () => {
    const handoff = createGoogleExchangeHandoff();
    const urls: string[] = [];
    const history = {
      state: { n: 1 },
      replaceState(state: unknown, _title: string, url: string) {
        urls.push(url);
        expect(state).toEqual({ n: 1 });
      }
    };
    const location = {
      hash: '#gx=one-time-code&ld_session=existing-transfer',
      href: 'https://app.example/login?email=a%40b.com#gx=one-time-code&ld_session=existing-transfer'
    };

    expect(handoff.stripLocation(location, history)).toBe(true);
    expect(urls).toEqual(['/login?email=a%40b.com#ld_session=existing-transfer']);
    expect(handoff.take()).toBe('one-time-code');
    expect(handoff.take()).toBe(null);
  });

  it('leaves a password-login ld_session hash untouched', () => {
    const handoff = createGoogleExchangeHandoff();
    let called = false;
    const history = {
      state: null,
      replaceState() {
        called = true;
      }
    };
    const location = {
      hash: '#ld_session=abc',
      href: 'https://app.example/onboarding#ld_session=abc'
    };

    expect(handoff.stripLocation(location, history)).toBe(false);
    expect(called).toBe(false);
    expect(handoff.take()).toBe(null);
  });
});
