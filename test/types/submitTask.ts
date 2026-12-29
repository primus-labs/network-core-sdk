// Compile only after npm run build. See the documented submitTask to attest workflow.
// npx tsc --noEmit --strict --skipLibCheck --target es2020 --module commonjs test/types/submitTask.ts
import type { PrimusNetwork } from '../../dist';

export async function submitThenAttest(sdk: PrimusNetwork) {
  const params = { address: '0x1111111111111111111111111111111111111111' };
  const submitted = await sdk.submitTask(params);

  return sdk.attest({
    ...params,
    ...submitted,
    requests: [{ url: 'https://example.invalid', method: 'GET', header: {}, body: '' }],
    responseResolves: [[{ keyName: 'name', parseType: 'json', parsePath: '$.name' }]],
  });
}
