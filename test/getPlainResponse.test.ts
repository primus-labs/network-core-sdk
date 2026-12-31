import { PrimusNetwork } from '../src/index';
import { getAttestation, getAttestationResult } from '../src/primus_zk';
import { sha256Hex } from '../src/utils/sha256Hex';
import { matchAttestedHash } from './helpers/matchAttestedHash';

jest.mock('../src/primus_zk', () => ({
  init: jest.fn(),
  getAttestation: jest.fn(),
  getAttestationResult: jest.fn(),
}));

describe('getAllJsonResponse / getPlainResponse (local, no network)', () => {
  const taskId = 'task-1';
  let network: PrimusNetwork;

  beforeEach(() => {
    jest.clearAllMocks();
    network = new PrimusNetwork();
    (network as any)._allJsonResponse = {
      [taskId]: [
        { id: '0', content: '{"events": {"score": 42, "name": "Alice"}}' },
        { id: '1', content: '<html><body><h4 id="y">2025</h4></body></html>' },
      ],
    };
    (network as any)._allResponseResolves = {
      [taskId]: [
        [
          { keyName: 'score', parseType: 'json', parsePath: '$.events.score' },
          { keyName: 'name', parseType: 'json', parsePath: '$.events.name' },
          { keyName: 'events', parseType: 'json', parsePath: '$.events' },
        ],
        [{ keyName: 'year', parseType: 'html', parsePath: '//h4[@id="y"]' }],
      ],
    };
  });

  it('getAllJsonResponse returns an array indexed by HTTP request', () => {
    const arr = network.getAllJsonResponse(taskId)!;
    expect(Array.isArray(arr)).toBe(true);
    expect(arr.length).toBe(2);
    expect(arr.map((item) => item.id)).toEqual(['0', '1']);
    expect(arr[1].content).toBe('<html><body><h4 id="y">2025</h4></body></html>');
    expect(network.getAllJsonResponse('unknown')).toBeUndefined();
  });

  it('json default path parses and stringifies non-string values', () => {
    expect(network.getPlainResponse(taskId, 0, '$.events.score')).toBe('42');
    expect(network.getPlainResponse(taskId, 0, '$.events')).toBe('{"score":42,"name":"Alice"}');
  });

  it('json default path returns strings as-is (no surrounding quotes)', () => {
    expect(network.getPlainResponse(taskId, 0, '$.events.name')).toBe('Alice');
  });

  it('raw:true returns original bytes from the source string', () => {
    expect(network.getPlainResponse(taskId, 0, '$.events.name', { raw: true })).toBe('"Alice"');
    expect(network.getPlainResponse(taskId, 0, '$.events.score', { raw: true })).toBe('42');
    expect(network.getPlainResponse(taskId, 0, '$', { raw: true })).toBe(
      '{"events": {"score": 42, "name": "Alice"}}'
    );
  });

  it('matches SHA256_EX attested hash only when raw:true is used', () => {
    const raw = network.getPlainResponse(taskId, 0, '$.events', { raw: true });
    const attestationData = JSON.stringify({ scoreboard: `0x${sha256Hex(raw!)}` });
    expect(matchAttestedHash({ raw, attestationData, keyName: 'scoreboard' })).toBe(true);
    expect(matchAttestedHash({
      raw: network.getPlainResponse(taskId, 0, '$.events'),
      attestationData,
      keyName: 'scoreboard',
    })).toBe(false);
  });

  it('html path slices original source via xpath', () => {
    expect(network.getPlainResponse(taskId, 1, '//h4[@id="y"]')).toBe('<h4 id="y">2025</h4>');
    expect(network.getPlainResponse(taskId, 1, '//h4[@id="y"]/@id')).toBe('y');
    expect(network.getPlainResponse(taskId, 1, '//h4[@id="y"]?')).toBe('<h4 id="y">2025</h4>');
  });

  it('html slices nested element and raw attribute value with line ending normalization', () => {
    const html =
      '<html><body>\n<div id="application_config" data-userinfo="a&amp;b"></div>\n' +
      '<div id="main_content" class="page_content">\n<table><tr><td>x</td></tr></table>\n</div>\n</body></html>';
    (network as any)._allJsonResponse[taskId][1].content = html;

    expect(network.getPlainResponse(taskId, 1, '//div[@id="main_content"]')).toBe(
      '<div id="main_content" class="page_content">\r\n<table><tr><td>x</td></tr></table>\r\n</div>'
    );
    // Attribute nodes return attr.value (jsdom-decoded), per zktls-core-sdk behavior
    expect(network.getPlainResponse(taskId, 1, '//div[@id="application_config"]/@data-userinfo')).toBe('a&b');
    expect(network.getPlainResponse(taskId, 1, '//div[@id="application_config"]/@data-userinfo?')).toBe('a&b');
  });

  it('matches parsePath within the HTTP request group to decide parseType', () => {
    (network as any)._allResponseResolves[taskId] = [
      [
        { keyName: 'htmlField', parseType: 'html', parsePath: '//div' },
        { keyName: 'jsonField', parseType: 'json', parsePath: '$.events.name' },
      ],
      [{ keyName: 'jsonField2', parseType: 'json', parsePath: '$.a' }],
    ];
    (network as any)._allJsonResponse[taskId][1] = {
      id: '1',
      content: '{"a": "hello"}',
    };

    expect(network.getPlainResponse(taskId, 1, '$.a')).toBe('hello');
    expect(network.getPlainResponse(taskId, 1, '$.a', { raw: true })).toBe('"hello"');
    expect(network.getPlainResponse(taskId, 0, '$.events.name')).toBe('Alice');
  });

  it('falls back to path-based parseType when template parseType is empty', () => {
    (network as any)._allResponseResolves[taskId] = [
      [{ keyName: 'score', parseType: '', parsePath: '$.events.score' }],
      [{ keyName: 'html', parseType: '', parsePath: '//h4[@id="y"]' }],
    ];
    expect(network.getPlainResponse(taskId, 0, '$.events.name', { raw: true })).toBe('"Alice"');
    expect(network.getPlainResponse(taskId, 1, '//h4[@id="y"]')).toBe('<h4 id="y">2025</h4>');
  });

  it('missing path / taskId / index returns empty string', () => {
    expect(network.getPlainResponse(taskId, 0, '$.events.nope')).toBe('');
    expect(network.getPlainResponse('unknown', 0, '$.events')).toBe('');
    expect(network.getPlainResponse(taskId, 9, '$.events')).toBe('');
    expect(network.getPlainResponse(taskId, 1, '//h4[@id="missing"]')).toBe('');
    expect(network.getPlainResponse(taskId, 0, 'not-json-or-html')).toBe('');
  });

  it('caches responses by HTTP request index from _processSingleAttestation', async () => {
    const fresh = new PrimusNetwork();
    (fresh as any).reportEventIfNeeded = jest.fn().mockResolvedValue(undefined);
    (getAttestation as jest.Mock).mockResolvedValue({ retcode: '0' });
    (getAttestationResult as jest.Mock).mockResolvedValue({
      retcode: '0',
      content: {
        balanceGreaterThanBaseValue: 'true',
        signature: '0xsignature',
        encodedData: JSON.stringify({ attestation: JSON.stringify({}) }),
        allJsonResponse: [
          '{"events": {"score": 42}}',
          '<html><body><h4 id="y">2025</h4></body></html>',
        ],
        privateData: '{}',
      },
    });
    const responseResolves = [
      [{ keyName: 'score', parseType: 'json', parsePath: '$.events.score', op: 'SHA256_EX' }],
      [{ keyName: 'year', parseType: 'html', parsePath: '//h4[@id="y"]', op: 'SHA256_EX' }],
    ];

    await (fresh as any)._processSingleAttestation(
      'wss://attestor.example',
      { getAllJsonResponse: 'true' },
      60000,
      taskId,
      '0xtxhash',
      responseResolves
    );

    expect(fresh.getAllJsonResponse(taskId)).toEqual([
      { id: '0', content: '{"events": {"score": 42}}' },
      { id: '1', content: '<html><body><h4 id="y">2025</h4></body></html>' },
    ]);
    expect(fresh.getPlainResponse(taskId, 0, '$.events.score', { raw: true })).toBe('42');
    expect(fresh.getPlainResponse(taskId, 1, '//h4[@id="y"]')).toBe('<h4 id="y">2025</h4>');
    expect(matchAttestedHash({
      raw: fresh.getPlainResponse(taskId, 0, '$.events.score', { raw: true }),
      attestationData: { score: `0x${sha256Hex('42')}` },
      keyName: 'score',
    })).toBe(true);
  });

  it('does not cache when getAllJsonResponse is not true', async () => {
    const fresh = new PrimusNetwork();
    (fresh as any).reportEventIfNeeded = jest.fn().mockResolvedValue(undefined);
    (getAttestation as jest.Mock).mockResolvedValue({ retcode: '0' });
    (getAttestationResult as jest.Mock).mockResolvedValue({
      retcode: '0',
      content: {
        balanceGreaterThanBaseValue: 'true',
        signature: '0xsignature',
        encodedData: JSON.stringify({ attestation: JSON.stringify({}) }),
        allJsonResponse: ['{"events": {"score": 42}}'],
        privateData: '{}',
      },
    });

    await (fresh as any)._processSingleAttestation(
      'wss://attestor.example',
      { getAllJsonResponse: 'false' },
      60000,
      taskId,
      '0xtxhash',
      [[{ keyName: 'score', parseType: 'json', parsePath: '$.events.score' }]]
    );

    expect(fresh.getAllJsonResponse(taskId)).toBeUndefined();
    expect(fresh.getPlainResponse(taskId, 0, '$.events.score')).toBe('');
  });
});
