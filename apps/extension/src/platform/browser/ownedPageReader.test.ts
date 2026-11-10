import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createOwnedPageReader } from './ownedPageReader';
const marker = '12345678-1234-1234-1234-123456789abc';
const url = `https://synthetic.test/star/a#javdb-subscription-${marker}`;
let currentUrl: string;let saved: Record<string, unknown>;let message: ReturnType<typeof vi.fn>;let remove: ReturnType<typeof vi.fn>;
beforeEach(() => {
  currentUrl = url;saved = {};message = vi.fn().mockResolvedValue({ success: true, page: { synthetic: true } });remove = vi.fn();
  vi.stubGlobal('crypto', { randomUUID: () => marker });
  vi.stubGlobal('chrome', { storage: { local: { get: vi.fn(async () => saved), set: vi.fn(async value => { saved = { ...saved, ...value }; }), remove: vi.fn(async key => { delete saved[key]; }) } }, tabs: { create: vi.fn(async () => ({ id: 1 })), get: vi.fn(async () => ({ url: currentUrl, status: 'complete' })), sendMessage: message, remove } });
});
afterEach(() => { vi.unstubAllGlobals(); });
describe('owned source scan tabs', () => {
  it('reads and closes only the exact marked tab then drops its recovery record', async () => {
    expect(await createOwnedPageReader().read('https://synthetic.test/star/a')).toEqual({ synthetic: true });
    expect(remove).toHaveBeenCalledWith(1);expect(saved).toEqual({});
  });
  it('rejects user navigation after a successful response and leaves that tab open', async () => {
    message.mockImplementationOnce(async () => { currentUrl = 'https://synthetic.test/user-page';return { success: true, page: {} }; });
    await expect(createOwnedPageReader().read('https://synthetic.test/star/a')).rejects.toThrow();expect(remove).not.toHaveBeenCalled();
  });
  it('recovers only exact owned tabs, never a reused tabId or malformed local record', async () => {
    saved = { source_subscription_owned_page: { tabId: 1, url } };await createOwnedPageReader().recover();expect(remove).toHaveBeenCalledOnce();remove.mockClear();
    saved = { source_subscription_owned_page: { tabId: 1, url } };currentUrl = 'https://synthetic.test/other';await createOwnedPageReader().recover();expect(remove).not.toHaveBeenCalled();
    saved = { source_subscription_owned_page: { tabId: 1, url: 'not a URL' } };await createOwnedPageReader().recover();expect(saved).toEqual({});
  });
});
