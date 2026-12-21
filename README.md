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
