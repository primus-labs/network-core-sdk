import path from 'node:path';
import * as native from '../src/nativeProcess';
import * as utils from '../src/utils';
import { PrimusNetwork } from '../src/index';

const { runNative } = native;

const worker = path.join(__dirname, 'fixtures', 'nativeProcess.cjs');
const run = (params: string, timeout = 3000) => runNative({ params, timeout }, worker);

describe('isolated native backend', () => {
  afterEach(() => jest.restoreAllMocks());

  it('releases the SDK after a worker crash without resubmitting the task', async () => {
    const sdk = new PrimusNetwork();
    const provider = { _isSigner: true, provider: { getNetwork: jest.fn().mockResolvedValue({ chainId: 84532 }) } };
    const submit = jest.spyOn(sdk, 'submitTask').mockRejectedValue(new Error('unexpected submission'));
    const isolated = jest.spyOn(native, 'runNative')
      .mockResolvedValueOnce({ ok: true })
      .mockImplementationOnce(() => run('signal'))
      .mockResolvedValueOnce({
        ok: true,
        start: { retcode: '0' },
        result: {
          retcode: '0',
          content: {
            balanceGreaterThanBaseValue: 'true',
            signature: 'fixture',
            encodedData: JSON.stringify({ attestation: '{}', taskId: 'existing' })
          }
        }
      });
    await sdk.init(provider, 84532, 'native-isolated');
    Object.assign(sdk, { _nodeContract: { getNodeInfo: jest.fn().mockResolvedValue({ urls: ['only.example'] }) } });
    jest.spyOn(utils, 'findFastestWs').mockResolvedValue('only.example');
    const params = {
      taskAttestors: ['node'],
      taskId: 'existing',
      taskTxHash: 'tx',
      address: '0x0000000000000000000000000000000000000001',
      requests: [{ url: 'https://example.org', method: 'GET', header: {}, body: '' }],
      responseResolves: [[{ keyName: 'id', parseType: 'json', parsePath: '$.id' }]]
    };
    await expect(sdk.attest(params)).rejects.toMatchObject({ code: 'NATIVE_WORKER_EXIT' });
    expect(isolated).toHaveBeenCalledTimes(2);
    await expect(sdk.attest(params)).resolves.toMatchObject([{ taskId: 'existing' }]);
    expect(isolated).toHaveBeenCalledTimes(3);
    expect(submit).not.toHaveBeenCalled();
  });

  it('reaps the child if the request cannot be serialized', async () => {
    const params: Record<string, unknown> = {};
    params.circular = params;
    await expect(runNative({ params, timeout: 3000 }, worker)).rejects.toMatchObject({ code: 'NATIVE_WORKER_ERROR' });
  });

  it('survives a fatal signal and can run the next job', async () => {
    await expect(run('signal')).rejects.toMatchObject({ code: 'NATIVE_WORKER_EXIT' });
    await expect(run('next')).resolves.toMatchObject({ start: { retcode: '0' } });
  });

  it.each(['exit', 'late-crash'])('requires a clean exit even after a reply (%s)', async action => {
    await expect(run(action)).rejects.toMatchObject({ code: 'NATIVE_WORKER_EXIT' });
  });

  it('bounds a stuck worker and releases its process', async () => {
    await expect(run('hang', 250)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('distinguishes a failed addon initialization from a crash', async () => {
    await expect(run('init-failure')).rejects.toMatchObject({ code: 'NATIVE_INIT_FAILED' });
  });

  it('does not forward the application environment', async () => {
    const before = process.env.PRIMUS_TEST_SENTINEL;
    try {
      process.env.PRIMUS_TEST_SENTINEL = 'parent';
      await expect(run('environment')).resolves.toMatchObject({ result: 'clean' });
    } finally {
      if (before === undefined) delete process.env.PRIMUS_TEST_SENTINEL;
      else process.env.PRIMUS_TEST_SENTINEL = before;
    }
  });
});
