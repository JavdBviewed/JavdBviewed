import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRIVE115_GATE_MESSAGE } from './gateProtocol';
import { createDrive115GateMessageClient, getDrive115GateMessageClient } from './gateMessageClient';

type RuntimeMessage = { type: string; [key: string]: unknown };

let sentMessages: RuntimeMessage[];
let responder: (message: RuntimeMessage) => unknown;
let lastErrorMessage: string | undefined;

function installChromeStub(): void {
  const runtime = {
    lastError: undefined as { message: string } | undefined,
    sendMessage(message: RuntimeMessage, callback: (response: unknown) => void): void {
      sentMessages.push(message);
      runtime.lastError = lastErrorMessage ? { message: lastErrorMessage } : undefined;
      callback(responder(message));
    },
  };
  vi.stubGlobal('chrome', { runtime });
}

beforeEach(() => {
  sentMessages = [];
  responder = () => ({ success: true });
  lastErrorMessage = undefined;
  installChromeStub();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('gateMessageClient 消息封装', () => {
  it('reserve/report/status/merge 发出对应的 DRIVE115_GATE_* 消息并可被响应覆盖类型字段', async () => {
    const client = createDrive115GateMessageClient();

    await client.reserve({ accountKey: 'appA:42', bucket: 'file-ops', client: 'dashboard' });
    await client.report({
      accountKey: 'appA:42',
      bucket: 'file-ops',
      leaseId: 'gl-1',
      ok: false,
      httpStatus: 200,
      code: '770004',
    });
    await client.status();
    await client.status({ accountKey: 'appA:42' });
    await client.merge({ accountKey: 'appA:42', state: { cooldownUntil: 5000, buckets: { 'file-ops': { retryAt: 5000 } } } });

    expect(sentMessages).toEqual([
      { type: DRIVE115_GATE_MESSAGE.RESERVE, accountKey: 'appA:42', bucket: 'file-ops', client: 'dashboard' },
      {
        type: DRIVE115_GATE_MESSAGE.REPORT,
        accountKey: 'appA:42',
        bucket: 'file-ops',
        leaseId: 'gl-1',
        ok: false,
        httpStatus: 200,
        code: '770004',
      },
      { type: DRIVE115_GATE_MESSAGE.STATUS },
      { type: DRIVE115_GATE_MESSAGE.STATUS, accountKey: 'appA:42' },
      {
        type: DRIVE115_GATE_MESSAGE.MERGE,
        accountKey: 'appA:42',
        state: { cooldownUntil: 5000, buckets: { 'file-ops': { retryAt: 5000 } } },
      },
    ]);
  });

  it('消息里的 type 由客户端固定写入（调用方传入的 type 不会覆盖）', async () => {
    const client = createDrive115GateMessageClient();
    await client.reserve({ type: 'EVIL_TYPE', accountKey: 'appA:42', bucket: 'file-ops' } as unknown as {
      accountKey?: string;
      bucket: string;
    });
    expect(sentMessages[0].type).toBe(DRIVE115_GATE_MESSAGE.RESERVE);
  });

  it('runtime.lastError 时 Promise reject', async () => {
    lastErrorMessage = 'The message port closed before a response was received.';
    const client = createDrive115GateMessageClient();
    await expect(client.status()).rejects.toThrow('The message port closed before a response was received.');
  });

  it('getDrive115GateMessageClient 返回复用的单例', () => {
    expect(getDrive115GateMessageClient()).toBe(getDrive115GateMessageClient());
  });
});
