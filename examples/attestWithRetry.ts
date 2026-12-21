import type { AttestAfterSubmitTaskParams, TaskInfo } from '../src/types';

// Use a read-only instance of the same TaskContract that accepted the task.
type Reader = {
  provider: {
    getBlock(tag: 'latest'): Promise<{ number: number; timestamp: number }>;
    getNetwork(): Promise<{ chainId: number }>;
  };
  queryTask(id: string, options: { blockTag: number }): Promise<TaskInfo>;
  taskTimeout(options: { blockTag: number }): Promise<unknown>;
};

const active = new Set<string>();
const delays = [1000, 2000];
const maxTimeout = 120_000;

// Read both values at the same height. A report can still land after this check.
async function retryTimeout(task: AttestAfterSubmitTaskParams, contract: Reader, chainId: number) {
  const { provider } = contract;
  if ((await provider.getNetwork()).chainId !== chainId) return 0;
  const block = await provider.getBlock('latest');
  if (!Number.isSafeInteger(block.number) || block.number < 0 || !Number.isSafeInteger(block.timestamp)) return 0;
  const options = { blockTag: block.number };
  const [info, lifetime] = await Promise.all([contract.queryTask(task.taskId, options), contract.taskTimeout(options)]);
  // INIT = 0. Refuse partial, reported, expired or mismatched tasks.
  if (
    info.taskStatus !== 0 ||
    info.submitter.toLowerCase() !== task.address.toLowerCase() ||
    info.attestors.length !== 1 ||
    info.attestors[0].toLowerCase() !== task.taskAttestors[0].toLowerCase() ||
    !info.taskResults.every((item) => /^0x0{64}$/.test(item.taskId))
  )
    return 0;
  const submitted = Number(info.submittedAt);
  const seconds = Number(lifetime);
  const now = Math.floor(Date.now() / 1000);
  if (
    Math.abs(now - block.timestamp) > 30 ||
    !Number.isSafeInteger(submitted) ||
    submitted <= 0 ||
    submitted > block.timestamp ||
    !Number.isSafeInteger(seconds) ||
    seconds <= 0
  )
    return 0;
  const remaining = submitted + seconds - Math.max(block.timestamp, now) - 5;
  return Number.isSafeInteger(remaining) && remaining > 0 ? Math.min(maxTimeout, remaining * 1000) : 0;
}

/**
 * Caller-side example for an already submitted, single-attestor task.
 * Pass sdk.attest.bind(sdk), never submitTask. Only opt in for repeatable reads.
 */
export async function attestWithRetry<T>(
  attest: (params: AttestAfterSubmitTaskParams, timeoutMs: number) => Promise<T>,
  params: AttestAfterSubmitTaskParams,
  contract: Reader,
  chainId: number,
  signal?: AbortSignal
): Promise<T> {
  const task = structuredClone(params);
  const key = chainId + ':' + task.taskId.toLowerCase();
  if (active.has(key)) throw new Error('Attestation already in progress');
  active.add(key);
  try {
    let timeout = maxTimeout;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await attest(structuredClone(task), timeout);
      } catch (error) {
        const delay = delays[attempt];
        if (
          !delay ||
          (error as { code?: string })?.code !== '10003' ||
          task.taskAttestors.length !== 1 ||
          !task.requests.length ||
          task.requests.some((request) => request.method !== 'GET' || (request.body != null && request.body !== ''))
        ) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
        signal?.throwIfAborted();
        timeout = await retryTimeout(task, contract, chainId);
        if (!timeout) throw error;
      }
    }
  } finally {
    active.delete(key);
  }
}
