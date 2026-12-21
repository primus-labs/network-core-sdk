import { PrimusNetwork } from '../src/index';
import * as zk from '../src/primus_zk';
import { assemblyParams } from '../src/assembly_params';

describe('attestation endpoint selection', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['proxytls', '/algorithm-proxy'],
    ['mpctls', '/algorithm']
  ] as const)('checks the %s algorithm endpoint before starting a proof', async (algorithmType, path) => {
    const sdk = new PrimusNetwork();
    const getNodeInfo = jest.fn().mockResolvedValue({ urls: ['only.example'] });
    Object.assign(sdk, { _nodeContract: { getNodeInfo } });
    const backend = jest.spyOn(zk, 'getAttestation').mockRejectedValue(new Error('backend reached'));
    const params = {
      taskAttestors: ['node'],
      taskId: 'task',
      taskTxHash: 'tx',
      address: '0x0000000000000000000000000000000000000001',
      requests: [{ url: 'https://example.org', method: 'GET', header: {}, body: '' }],
      responseResolves: [[{ keyName: 'id', parseType: 'json', parsePath: '$.id' }]],
      attMode: { algorithmType, resultType: 'plain' as const }
    };
    const original = globalThis.WebSocket;
    const urls: string[] = [];
    let offline = true;
    class Socket {
      onopen?: () => void;
      onerror?: () => void;
      close = jest.fn();
      constructor(url: string) {
        urls.push(url);
        queueMicrotask(() => offline ? this.onerror?.() : this.onopen?.());
      }
    }

    try {
      Object.assign(globalThis, { WebSocket: Socket });
      await expect(sdk.attest(params)).rejects.toThrow('All WebSocket connections failed');
      expect(backend).not.toHaveBeenCalled();
      expect(urls).toEqual(['wss://only.example' + path]);
      expect(assemblyParams({ ...params, algoDomain: 'only.example' }).padoUrl).toBe(urls[0]);

      // The same instance and existing task must be usable after a failed probe.
      offline = false;
      await expect(sdk.attest(params)).rejects.toThrow('backend reached');
      expect(backend).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.WebSocket = original;
    }
  });
});
