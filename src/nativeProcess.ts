import { fork } from 'node:child_process';
import { getAttestation, getAttestationResult, init } from './primus_zk';

type Job = {
  algorithmVersion?: string;
  params?: unknown;
  timeout: number;
};

type Reply =
  | { ok: true; start?: Awaited<ReturnType<typeof getAttestation>>; result?: Awaited<ReturnType<typeof getAttestationResult>> }
  | { ok: false; code: 'timeout' | 'NATIVE_INIT_FAILED' | 'NATIVE_CALL_FAILED' };

// The addon keeps state between submission and polling. Run both in one child.
// Only the assembled algorithm request crosses IPC, never a signer or provider.
async function execute(job: Job): Promise<Reply> {
  try {
    await init('native', { algorithmVersion: job.algorithmVersion });
  } catch {
    return { ok: false, code: 'NATIVE_INIT_FAILED' };
  }
  if (job.params === undefined) return { ok: true };
  try {
    const start = await getAttestation(job.params);
    if (start.retcode !== '0') return { ok: true, start };
    return { ok: true, start, result: await getAttestationResult(job.timeout) };
  } catch (error) {
    const timedOut = (error as { code?: string })?.code === 'timeout';
    return { ok: false, code: timedOut ? 'timeout' : 'NATIVE_CALL_FAILED' };
  }
}

if (require.main === module && process.send) {
  process.once('disconnect', () => process.exit(1));
  process.once('message', async (job: Job) => {
    const reply = await execute(job);
    process.send!(reply, (error: Error | null) => process.exit(error ? 1 : 0));
  });
}

export function runNative(job: Job, worker = __filename): Promise<Extract<Reply, { ok: true }>> {
  return new Promise((resolve, reject) => {
    const child = fork(worker, [], {
      execArgv: [],
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    });
    let reply: Reply | undefined;
    let failure: string | undefined;
    const stop = (code: string) => {
      failure ??= code;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('timeout'), Math.min(job.timeout, 2147483647));
    child.once('message', (message: Reply) => { reply = message; });
    child.once('error', () => stop('NATIVE_WORKER_ERROR'));
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      if (!failure && status === 0 && reply?.ok) {
        resolve(reply);
        return;
      }
      const code = failure ?? (status === 0 && reply?.ok === false ? reply.code : 'NATIVE_WORKER_EXIT');
      reject(Object.assign(new Error(`Native worker failed (${code})`), { code, signal, status }));
    });
    try {
      child.send(job, error => {
        if (error) stop('NATIVE_WORKER_ERROR');
      });
    } catch {
      // Serialization can fail synchronously, before the send callback runs.
      stop('NATIVE_WORKER_ERROR');
    }
  });
}
