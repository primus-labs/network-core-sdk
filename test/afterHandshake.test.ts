import { PrimusNetwork } from '../src/index';
import * as zk from '../src/primus_zk';
import * as native from '../src/nativeProcess';

const task = {
  taskAttestors: ['fixture'],
  taskId: 'unchanged-task',
  taskTxHash: 'unchanged-tx',
  address: '0x0000000000000000000000000000000000000001',
  requests: [{ url: 'https://example.org', method: 'GET', header: {}, body: '' }],
  responseResolves: [[{ keyName: 'id', parseType: 'json', parsePath: '$.id' }]]
};

const interrupted = {
  retcode: '2',
  details: { errlog: { code: '0' }, offline: { errlog: { code: '10003' } } }
};
const recovered = {
  retcode: '0',
  content: {
    balanceGreaterThanBaseValue: 'true',
    signature: 'local-fixture',
    encodedData: JSON.stringify({ taskId: task.taskId, attestation: '{}' })
  }
};

describe('SDK boundary after a successful probe, simulated algorithm responses', () => {
  afterEach(() => jest.restoreAllMocks());
  it.each([
    ['native', '0', '10003'],
    ['native-isolated', '0', '10003'],
    ['native', undefined, '10003'],
    ['native', '10004', '10004']
  ] as const)('%s with primary code %s propagates %s before caller retry', async (mode, primary, expected) => {
    const failure = { ...interrupted, details: { ...interrupted.details, errlog: { code: primary } } };

    const original = globalThis.WebSocket;
    let opened = 0;
    class Socket {
      onopen?: () => void;
      close = jest.fn();
      constructor() {
        queueMicrotask(() => {
          opened++;
          this.onopen?.();
        });
      }
    }
    const sdk = new PrimusNetwork();
    const submit = jest.spyOn(sdk, 'submitTask').mockRejectedValue(new Error('unexpected payment'));
    const start = { retcode: '0' };
    const run = jest
      .spyOn(native, 'runNative')
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, start, result: failure })
      .mockResolvedValueOnce({ ok: true, start, result: recovered });
    jest.spyOn(zk, 'init').mockResolvedValue('ok');
    jest.spyOn(zk, 'getAttestation').mockResolvedValue(start);
    const poll = jest.spyOn(zk, 'getAttestationResult').mockResolvedValueOnce(failure).mockResolvedValueOnce(recovered);
    const provider = { _isSigner: true, provider: { getNetwork: jest.fn().mockResolvedValue({ chainId: 84532 }) } };
    await sdk.init(provider, 84532, mode);
    Object.assign(sdk, { _nodeContract: { getNodeInfo: jest.fn().mockResolvedValue({ urls: ['fixture.example'] }) } });
    try {
      Object.assign(globalThis, { WebSocket: Socket });
      await expect(sdk.attest(task)).rejects.toMatchObject({ code: expected });
      expect(opened).toBe(1);
      if (mode === 'native') expect(poll).toHaveBeenCalledTimes(1);
      else expect(run).toHaveBeenCalledTimes(2);
      if (expected !== '10003') return;
      await expect(sdk.attest(task)).resolves.toMatchObject([{ taskId: task.taskId }]);
      expect(opened).toBe(2);
      expect(submit).not.toHaveBeenCalled();
    } finally {
      globalThis.WebSocket = original;
    }
  });
});
