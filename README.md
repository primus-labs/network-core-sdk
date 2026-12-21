# network-core-sdk
Primus Network zkTLS Core SDK

## installation

```sh
npm install
```


## test

```sh
npm run test [-- test/xxxx.text.ts]
```

## Isolating the native addon in Node.js

Applications that must survive a native crash can opt in when initializing the SDK.

```ts
const sdk = new PrimusNetwork();
await sdk.init(provider, chainId, 'native-isolated');
```

This mode checks addon initialization in a child process before returning from
`init`. Each attestor then runs in a fresh process, with submission to the
algorithm and result polling kept together. Process startup counts toward the
per-attestor timeout. The existing `auto`, `native` and `wasm` modes keep their
execution model.

A child that exits unexpectedly rejects the call with `NATIVE_WORKER_EXIT`.
The SDK does not resubmit the task. Check the existing task's status before
retrying because a report may already have reached the network.

Use the compiled Node.js package with child processes enabled. The worker
receives the assembled attestation request over local IPC, including any
request credentials. Only PATH and TMPDIR are inherited from the environment.
Process isolation contains a crash but does not provide a security sandbox.

## Retrying an interrupted attestation

If the algorithm reports error `10003` only in the offline phase, the SDK
surfaces it when the main error code is missing or zero. A more specific
main error takes precedence. The SDK does not retry automatically.

[attestWithRetry](examples/attestWithRetry.ts) is a caller-side example for
an **already submitted** task. Use it only for reads you know are safe to
repeat. Supply the original task parameters and a read-only ethers v5
contract for the same deployment, using the task ABI in `src/config`.

```ts
import { attestWithRetry } from './examples/attestWithRetry';

const reader = {
  provider: contract.provider,
  queryTask: (id: string, opts: { blockTag: number }) => contract.queryTask(id, opts),
  taskTimeout: (opts: { blockTag: number }) => contract.taskTimeout(opts)
};
const results = await attestWithRetry(sdk.attest.bind(sdk), params, reader, chainId);
```

Only a single attestor and bodyless GET requests qualify. After a `10003`
failure, the example waits one second before the first retry and two before
the second. It checks the chain, submitter, attestor, pending status, results
and expiry before each retry. The reads use one block height per attempt.
A stale block, read failure or insufficient time stops recovery.

The example never calls `submitTask`. Its in-memory guard covers concurrent
calls in one module instance. A report can still arrive after a state check.
Reconcile the original task before considering a new submission. An optional
`AbortSignal` prevents subsequent attempts without cancelling an in-flight call.
