import { attestWithRetry } from '../examples/attestWithRetry';

const task = {
  taskAttestors: ['node'],
  taskId: 'existing',
  taskTxHash: 'tx',
  address: 'owner',
  requests: [{ url: 'https://example.org', method: 'GET', header: {}, body: '' }],
  responseResolves: [[{ keyName: 'id', parseType: 'json', parsePath: '$.id' }]]
};
const failure = { code: '10003' };
const pending = {
  taskStatus: 0,
  submitter: 'owner',
  attestors: ['node'],
  submittedAt: 1000,
  taskResults: [{ taskId: '0x' + '0'.repeat(64) }]
};

function setup() {
  const attest = jest.fn().mockRejectedValue(failure);
  const reader = {
    provider: {
      getBlock: jest.fn().mockResolvedValue({ timestamp: 1100, number: 42 }),
      getNetwork: jest.fn().mockResolvedValue({ chainId: 84532 })
    },
    queryTask: jest.fn().mockResolvedValue(pending),
    taskTimeout: jest.fn().mockResolvedValue(900)
  };
  return { attest, reader };
}

describe('bounded caller retries', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: 1100000 });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('checks the original task after backoff and never submits a new task', async () => {
    const { attest, reader } = setup();
    attest.mockRejectedValueOnce(failure).mockResolvedValueOnce('ok');
    const result = attestWithRetry(attest, task, reader, 84532);
    await jest.advanceTimersByTimeAsync(999);
    expect(reader.queryTask).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('ok');
    expect(reader.queryTask).toHaveBeenCalledWith(task.taskId, { blockTag: 42 });
    expect(reader.taskTimeout).toHaveBeenCalledWith({ blockTag: 42 });
    expect(attest.mock.calls.map(([p]) => p.taskTxHash)).toEqual(['tx', 'tx']);
  });

  it('limits retry to two attempts and refuses a concurrent caller', async () => {
    const { attest, reader } = setup();
    const done = expect(attestWithRetry(attest, task, reader, 84532)).rejects.toBe(failure);
    await expect(attestWithRetry(attest, task, reader, 84532)).rejects.toThrow('in progress');
    await jest.advanceTimersByTimeAsync(2999);
    expect(attest).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    await done;
    expect(attest).toHaveBeenCalledTimes(3);
    expect(reader.queryTask).toHaveBeenCalledTimes(2);
  });

  it.each([
    { taskStatus: 1 },
    { taskStatus: 2 },
    { taskStatus: 4 },
    { submitter: 'other' },
    { attestors: ['other'] },
    { submittedAt: 100 },
    { taskResults: [{ taskId: 'reported' }] }
  ])('stops when the chain state is ineligible %j', async (change) => {
    const { attest, reader } = setup();
    reader.queryTask.mockResolvedValue({ ...pending, ...change });
    const done = expect(attestWithRetry(attest, task, reader, 84532)).rejects.toBe(failure);
    await jest.runAllTimersAsync();
    await done;
    expect(attest).toHaveBeenCalledTimes(1);
  });

  it('stops on an RPC error', async () => {
    const { attest, reader } = setup();
    reader.queryTask.mockRejectedValue(new Error('RPC unavailable'));
    const done = expect(attestWithRetry(attest, task, reader, 84532)).rejects.toThrow('RPC unavailable');
    await jest.runAllTimersAsync();
    await done;
    expect(attest).toHaveBeenCalledTimes(1);
  });

  it('does not repeat POST requests or unrelated errors', async () => {
    const { attest, reader } = setup();
    const post = { ...task, requests: [{ ...task.requests[0], method: 'POST' }] };
    await expect(attestWithRetry(attest, post, reader, 84532)).rejects.toBe(failure);
    attest.mockRejectedValue({ code: '10004' });
    await expect(attestWithRetry(attest, task, reader, 84532)).rejects.toMatchObject({ code: '10004' });
    expect(reader.queryTask).not.toHaveBeenCalled();
    expect(attest).toHaveBeenCalledTimes(2);
  });

  it('stops before reading task data on the wrong chain', async () => {
    const { attest, reader } = setup();
    reader.provider.getNetwork.mockResolvedValue({ chainId: 1 });
    const done = expect(attestWithRetry(attest, task, reader, 84532)).rejects.toBe(failure);
    await jest.runAllTimersAsync();
    await done;
    expect(reader.queryTask).not.toHaveBeenCalled();
    expect(attest).toHaveBeenCalledTimes(1);
  });

  it('does not retry using a stale head', async () => {
    const { attest, reader } = setup();
    reader.provider.getBlock.mockResolvedValue({ timestamp: 1050, number: 41 });
    const done = expect(attestWithRetry(attest, task, reader, 84532)).rejects.toBe(failure);
    await jest.runAllTimersAsync();
    await done;
    expect(attest).toHaveBeenCalledTimes(1);
  });

  it('observes cancellation during backoff and releases the task', async () => {
    const { attest, reader } = setup();
    const controller = new AbortController();
    const done = expect(attestWithRetry(attest, task, reader, 84532, controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    });
    await jest.advanceTimersByTimeAsync(100);
    controller.abort();
    await jest.runAllTimersAsync();
    await done;
    expect(reader.queryTask).not.toHaveBeenCalled();
    attest.mockResolvedValueOnce('ok');
    await expect(attestWithRetry(attest, task, reader, 84532)).resolves.toBe('ok');
  });

  it('reduces the timeout near expiry and keeps the original request snapshot', async () => {
    const { attest, reader } = setup();
    reader.taskTimeout.mockResolvedValue(116n);
    attest.mockRejectedValueOnce(failure).mockResolvedValueOnce('ok');
    const input = structuredClone(task);
    const result = attestWithRetry(attest, input, reader, 84532);
    input.requests[0].method = 'POST';
    input.taskTxHash = 'other';
    await jest.runAllTimersAsync();
    await expect(result).resolves.toBe('ok');
    expect(attest).toHaveBeenLastCalledWith(task, 10000);
  });

  it.each([
    { taskAttestors: ['node', 'other'] },
    { requests: [] },
    { requests: [{ ...task.requests[0], body: 'payload' }] }
  ])('does not replay ineligible requests %j', async (change) => {
    const { attest, reader } = setup();
    await expect(attestWithRetry(attest, { ...task, ...change }, reader, 84532)).rejects.toBe(failure);
    expect(reader.queryTask).not.toHaveBeenCalled();
    expect(attest).toHaveBeenCalledTimes(1);
  });
});
