import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

type StorageMap = Record<string, string>;

const { routerReplace } = vi.hoisted(() => ({
  routerReplace: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/router', () => ({
  default: {
    currentRoute: { value: { name: 'dashboard' } },
    replace: routerReplace,
  },
}));

vi.mock('@/config/posthogUser', () => ({
  identifyProductUser: vi.fn(),
  captureUserLoggedIn: vi.fn(),
  resetPosthog: vi.fn(),
}));

vi.mock('@/stores/appShell', () => ({
  useAppShellStore: () => ({ clear: vi.fn() }),
}));

vi.mock('@/utils/tenantSchemaApiCache', () => ({
  invalidateTenantSchemaCaches: vi.fn(),
}));

vi.mock('@/utils/addonNavigation', () => ({
  invalidateAddonNavigationCache: vi.fn(),
}));

vi.mock('@/services/offlineDb.js', () => ({
  clearAllData: () => Promise.resolve(),
}));

function createStorageMock(initial: StorageMap = {}) {
  let store: StorageMap = { ...initial };
  return {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

function installLocation(hostname: string, protocol = 'https:', port = '') {
  const replace = vi.fn();
  vi.stubGlobal('window', {
    location: { hostname, protocol, port, replace },
  });
  return replace;
}

const fetchMock = vi.fn(async () => ({ ok: true }));
const PRODUCTION_LOGIN = 'https://app.arivusystems.com/login?logout=1';

describe('authStore.logout redirect', () => {
  let useAuthStore: typeof import('@/stores/auth').useAuthStore;

  beforeAll(async () => {
    vi.stubGlobal('localStorage', createStorageMock());
    vi.stubGlobal('sessionStorage', createStorageMock());
    vi.stubGlobal('fetch', fetchMock);
    ({ useAuthStore } = await import('@/stores/auth'));
  });

  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    sessionStorage.clear();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true });
    routerReplace.mockClear();
  });

  function seedSession(store: ReturnType<typeof useAuthStore>, token = 'token-1') {
    store.sessionLimit = { maxSessions: 2 };
    store.user = { _id: 'u1', token };
    store.organization = { _id: 'o1' };
    localStorage.setItem('user', JSON.stringify(store.user));
    localStorage.setItem('organization', JSON.stringify(store.organization));
  }

  function expectSessionCleared(store: ReturnType<typeof useAuthStore>) {
    expect(store.user).toBeNull();
    expect(store.organization).toBeNull();
    expect(store.sessionLimit).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('organization')).toBeNull();
  }

  async function logoutAndFlush(store: ReturnType<typeof useAuthStore>) {
    await store.logout();
    // logout() starts the router import without awaiting it.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('revokes the token and redirects the production host to the canonical login', async () => {
    const replace = installLocation('app.arivusystems.com');
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/logout'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer token-1' }),
      })
    );
    expectSessionCleared(store);
    expect(replace).toHaveBeenCalledWith(PRODUCTION_LOGIN);
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('redirects production tenant hosts to the canonical login', async () => {
    const replace = installLocation('acme.app.arivusystems.com');
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expect(replace).toHaveBeenCalledWith(PRODUCTION_LOGIN);
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('keeps lookalike domains that only embed the production hostname on the in-app login route', async () => {
    const replace = installLocation('notacme.app.arivusystems.com.evil.com');
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expect(replace).not.toHaveBeenCalled();
    expect(routerReplace).toHaveBeenCalledWith({ name: 'login' });
  });

  it('keeps staging on the in-app login route', async () => {
    const replace = installLocation('staging.arivusystems.com');
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expectSessionCleared(store);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
    expect(routerReplace).toHaveBeenCalledWith({ name: 'login' });
  });

  it('keeps localhost on the in-app login route', async () => {
    const replace = installLocation('localhost', 'http:', '5173');
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expect(replace).not.toHaveBeenCalled();
    expect(routerReplace).toHaveBeenCalledWith({ name: 'login' });
  });

  it('sends local tenant subdomains to the localhost login', async () => {
    const replace = installLocation('acme.localhost', 'http:', '5173');
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expect(replace).toHaveBeenCalledWith('http://localhost:5173/login?logout=1');
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it('clears the session when token revocation fails', async () => {
    const replace = installLocation('app.arivusystems.com');
    fetchMock.mockRejectedValueOnce(new Error('network'));
    const store = useAuthStore();
    seedSession(store);

    await logoutAndFlush(store);

    expect(fetchMock).toHaveBeenCalledOnce();
    expectSessionCleared(store);
    expect(replace).toHaveBeenCalledWith(PRODUCTION_LOGIN);
  });

  it('does not revoke placeholder tokens', async () => {
    installLocation('staging.arivusystems.com');
    const store = useAuthStore();
    store.user = { _id: 'u1', token: 'undefined' };

    await logoutAndFlush(store);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.user).toBeNull();
  });
});
