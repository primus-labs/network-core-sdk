import { PrimusNetwork } from '../src';
import { TaskStatus } from '../src/types';

describe('verifyAndPollTaskResult total timeout', () => {
  const params = { taskId: 'sample', intervalMs: 20, timeoutMs: 100 };
  const pending = () => new Promise<never>(() => {});
  const status = (taskStatus: TaskStatus) => ({ taskStatus, taskResults: [] });
  let sdk: PrimusNetwork;
  let query: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    sdk = new PrimusNetwork();
    query = jest.fn();
    Object.assign(sdk, { _taskContract: { queryTask: query } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function checkDeadline(hash?: string, expected: unknown = 'Polling timeout') {
    const done = jest.fn();
    sdk.verifyAndPollTaskResult({ ...params, reportTxHash: hash })
      .then(done, error => done(error.message));
    await jest.advanceTimersByTimeAsync(99);
    expect(done).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith(expected);
    expect(jest.getTimerCount()).toBe(0);
  }

  it('bounds receipt waiting and ignores a late receipt', async () => {
    const receipt = jest.spyOn(sdk, 'getReportTxReceipt').mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve({ blockNumber: 42 }), 80))
    );
    const short = { ...params, timeoutMs: 50, reportTxHash: 'tx' };
    const done = jest.fn();
    sdk.verifyAndPollTaskResult(short).then(done, err => done(err.message));
    await jest.advanceTimersByTimeAsync(50);
    expect(done).toHaveBeenCalledWith('Polling timeout');
    await jest.advanceTimersByTimeAsync(50);
    expect(receipt).toHaveBeenCalledWith('tx', 1, 50);
    expect(query).not.toHaveBeenCalled();
  });

  it('charges receipt time against the same budget', async () => {
    jest.spyOn(sdk, 'getReportTxReceipt').mockImplementation(
      () => new Promise(resolve => setTimeout(() => resolve({ blockNumber: 42 }), 65))
    );
    query.mockRejectedValue(new Error('unavailable'));
    await checkDeadline('tx');
    expect(query).toHaveBeenCalledWith('sample', 42);
  });

  it('bounds the initial read', async () => {
    query.mockImplementation(pending);
    await checkDeadline();
  });

  it('bounds stalled retries without overlapping reads', async () => {
    query.mockRejectedValueOnce(new Error('busy')).mockImplementation(pending);
    await checkDeadline();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([TaskStatus.INIT, TaskStatus.FAILED])('reports failure for status %i', async state => {
    query.mockResolvedValue(status(state));
    await checkDeadline(undefined, 'Polling fail');
  });

  it.each([TaskStatus.PARTIAL_SUCCESS, TaskStatus.PARTIAL_SUCCESS_SETTLED])(
    'returns partial results at the deadline for status %i', async state => {
      query.mockResolvedValue(status(state));
      await checkDeadline(undefined, []);
    }
  );

  it('keeps an early receipt failure and clears the deadline', async () => {
    const error = new Error('receipt failed');
    jest.spyOn(sdk, 'getReportTxReceipt').mockRejectedValue(error);
    await expect(sdk.verifyAndPollTaskResult({ ...params, reportTxHash: 'tx' })).rejects.toBe(error);
    expect(query).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not schedule retries when an initial read returns late', async () => {
    query.mockImplementation(() => new Promise(resolve =>
      setTimeout(() => resolve(status(TaskStatus.INIT)), 130)
    ));
    const done = jest.fn();
    sdk.verifyAndPollTaskResult(params).then(done, error => done(error.message));
    await jest.advanceTimersByTimeAsync(180);
    expect(done).toHaveBeenCalledWith('Polling timeout');
    expect(query).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('retains the last partial result if a later read stalls', async () => {
    query.mockResolvedValueOnce({
      taskStatus: TaskStatus.PARTIAL_SUCCESS,
      taskResults: [{ attestation: { timestamp: { toNumber: () => 12 }, request: [], responseResolve: [] } }],
    }).mockImplementation(pending);
    await checkDeadline(undefined, [{ attestation: { timestamp: 12, request: [], responseResolve: [] } }]);
  });

  it('recovers before the deadline and clears timers', async () => {
    query.mockRejectedValueOnce(new Error('busy')).mockResolvedValue(status(TaskStatus.SUCCESS));
    const result = sdk.verifyAndPollTaskResult(params);
    await jest.advanceTimersByTimeAsync(20);
    await expect(result).resolves.toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });
});
