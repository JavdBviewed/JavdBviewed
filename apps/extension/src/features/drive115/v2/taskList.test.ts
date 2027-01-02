/** @description 任务页直接请求列表，不发送没有后台接收器的消息；业务错误保持失败。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../utils/storage', () => ({ getSettings: async () => ({ drive115: {} }) }));
vi.mock('./logs', () => ({ addLogV2: vi.fn() }));
import { createDrive115AllowAllGateClientForTests, setDrive115V2GateClientForTests } from './backgroundProxy';
import { getDrive115V2Service } from './index';
// 本文件只验证单次请求与业务结果保持：注入放行型假闸门，避免两次用例落在同一桶间隔内被拒
beforeEach(() => { setDrive115V2GateClientForTests(createDrive115AllowAllGateClientForTests()); });
afterEach(() => { setDrive115V2GateClientForTests(null); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe('115 task list request', () => {
  it.each([true, false])('uses one HTTP request and preserves business result: %s', async success => {
    const sendMessage = vi.fn((_message, callback) => callback(undefined));
    vi.stubGlobal('chrome', { runtime: { id: 'synthetic-extension', sendMessage } });
    const data = { tasks: [], count: 0, page_count: 1 };
    const body = success ? { state: true, data } : { state: false, code: 40140125, message: 'access_token 无效' };
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal('fetch', fetch);
    const result = await getDrive115V2Service().getTaskList({ accessToken: 'synthetic-token', page: 2 });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    expect(String(fetch.mock.calls[0][0])).toContain('/open/offline/get_task_list?page=2');
    expect(result.success).toBe(success);
    if (success) expect(result.data).toEqual(data);
    else expect(result.message).toContain('access_token');
  });
});
