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

## Reading Raw Responses (`getAllJsonResponse` / `getPlainResponse`)

Both APIs require `getAllJsonResponse: "true"` (the string `"true"`) in `attest()` parameters. Raw responses are cached by `taskId`, one item per HTTP request in request order.

```typescript
const submitResult = await primusNetwork.submitTask({ address });
const attestationList = await primusNetwork.attest({
  address,
  ...submitResult,
  requests,
  responseResolves, // e.g. [[{ keyName: 'scoreboard', parseType: 'json', parsePath: '$.events', op: 'SHA256_EX' }]]
  getAllJsonResponse: 'true',
});
const taskId = submitResult.taskId;

// [{ id: '0', content: '<raw body of request 0>' }, ...]
const all = primusNetwork.getAllJsonResponse(taskId);

// `index` is the HTTP request index; a trailing `?` on the path is stripped
primusNetwork.getPlainResponse(taskId, 0, '$.events.name');            // 'Alice'
primusNetwork.getPlainResponse(taskId, 0, '$.events.name', { raw: true }); // '"Alice"'
primusNetwork.getPlainResponse(taskId, 0, '//div[@id="main_content"]');
```

- `getAllJsonResponse(taskId)` returns `AllJsonResponseItem[] | undefined`; `id` is the HTTP request index string and `content` is the raw body string.
- Without `getAllJsonResponse: "true"`, `getAllJsonResponse()` returns `undefined` and `getPlainResponse()` returns `''`. When multiple attestors are used, the last attestor's raw responses win.
- `raw: true` returns the original raw field bytes (quotes preserved for JSON strings) so you can compute `sha256Hex(raw)` and compare it with `JSON.parse(attestation.data)[keyName]` (strip a leading `0x`) for `SHA256_EX` templates. `SHA256_WITH_SALT` templates use salted hashes and will not match.
- `raw` is opt-in: the default path parses JSON and returns strings as-is, other values via `JSON.stringify`. HTML always slices original source bytes via XPath (`nodeLocation`, normalized to `\r\n`); attribute nodes return `attr.value`.

