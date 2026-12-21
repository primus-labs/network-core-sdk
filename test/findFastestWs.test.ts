import { findFastestWs } from '../src/utils';

class Probe {
  static instances: Probe[] = [];
  onopen?: () => void;
  onerror?: () => void;
  onclose?: () => void;
  close = jest.fn();

  constructor(readonly url: string) {
    if (url.includes('invalid host')) throw new SyntaxError('Invalid URL');
    Probe.instances.push(this);
  }
}

describe('findFastestWs', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');

  beforeEach(() => {
    jest.useFakeTimers();
    Probe.instances = [];
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Probe });
  });

  afterEach(() => {
    jest.useRealTimers();
    if (original) Object.defineProperty(globalThis, 'WebSocket', original);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
  });

  it('waits for a single endpoint to open and closes the probe', async () => {
    const result = findFastestWs(['only.example']);
    const onSelected = jest.fn();
    const selected = result.then(onSelected);
    await Promise.resolve();
    expect(onSelected).not.toHaveBeenCalled();
    const [probe] = Probe.instances;
    expect(probe.url).toBe('wss://only.example/algoproxy');
    probe.onopen?.();
    await selected;
    expect(onSelected).toHaveBeenCalledWith('only.example');
    expect(probe.close).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects a failed single endpoint before the timeout', async () => {
    const result = findFastestWs(['offline.example']);
    Probe.instances[0].onerror?.();
    await expect(result).rejects.toThrow('All WebSocket connections failed');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('counts error followed by close only once while another endpoint can win', async () => {
    const result = findFastestWs(['first.example', 'second.example']);
    const [first, second] = Probe.instances;
    first.onerror?.();
    first.onclose?.();
    second.onopen?.();
    await expect(result).resolves.toBe('second.example');
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closes the remaining probes when an endpoint opens first', async () => {
    const result = findFastestWs(['slow.example', 'fast.example']);
    const [slow, fast] = Probe.instances;
    fast.onopen?.();
    slow.onerror?.();
    slow.onclose?.();
    await expect(result).resolves.toBe('fast.example');
    expect(slow.close).toHaveBeenCalledTimes(1);
    expect(fast.close).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects when the last endpoint closes before opening', async () => {
    const result = findFastestWs(['a.example', 'b.example']);
    Probe.instances[0].onerror?.();
    Probe.instances[1].onclose?.();
    await expect(result).rejects.toThrow('All WebSocket connections failed');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps racing when one constructor throws', async () => {
    const result = findFastestWs(['invalid host', 'valid.example']);
    Probe.instances[0]?.onopen?.();
    await expect(result).resolves.toBe('valid.example');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closes a stalled probe on timeout and ignores late events', async () => {
    const result = findFastestWs(['slow.example'], 100);
    jest.advanceTimersByTime(100);
    await expect(result).rejects.toThrow('Timeout');
    const [probe] = Probe.instances;
    probe.onopen?.();
    probe.onclose?.();
    expect(probe.close).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects an empty list without scheduling a timer', async () => {
    await expect(findFastestWs([])).rejects.toThrow('No WebSocket endpoints');
    expect(jest.getTimerCount()).toBe(0);
  });
});
