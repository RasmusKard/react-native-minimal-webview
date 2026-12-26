import { runInNewContext } from 'node:vm';

import { CONNECTION, createBridge } from '../bridge/createBridge';
import type { BridgeMessage } from '../bridge/protocol';

function setup(timeoutMs = 1000) {
  const bridge = createBridge({ allowedOrigins: ['https://example.com'], timeoutMs });
  const connection = bridge[CONNECTION];
  const sent: (BridgeMessage & { id?: string })[] = [];
  connection.attach((text) => sent.push(JSON.parse(text) as BridgeMessage & { id?: string }));
  const fromPage = (message: object) =>
    connection.receive({
      message: JSON.stringify({ doc: 'd1', ...message }),
      origin: 'https://example.com',
    });
  return { bridge, connection, sent, fromPage };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function runPage(script: string) {
  const sent: { kind: string; doc: string; value?: unknown }[] = [];
  const transport = {
    postMessage: (text: string) => {
      sent.push(JSON.parse(text) as (typeof sent)[number]);
    },
    onmessage: null as ((event: { data: string }) => void) | null,
  };
  const page = {
    location: { origin: 'https://example.com' },
    nativeBridgeTransport: transport,
    document: { readyState: 'complete', addEventListener: () => {} },
    addEventListener: () => {},
    setTimeout,
    clearTimeout,
    nativeBridge: undefined as
      | {
          handle(method: string, handler: (p: number) => unknown): void;
          call(method: string): Promise<unknown>;
        }
      | undefined,
  };
  Object.assign(page, { top: page, window: page });
  runInNewContext(script, page);
  return { page, sent, transport };
}

function connectedPage() {
  const bridge = createBridge({ allowedOrigins: ['https://example.com'], timeoutMs: 1000 });
  const connection = bridge[CONNECTION];
  const { page, sent, transport } = runPage(connection.script);
  const toNative = (text: string) =>
    connection.receive({ message: text, origin: 'https://example.com' });
  connection.attach((text) => transport.onmessage?.({ data: text }));
  for (const message of sent) toNative(JSON.stringify(message));
  transport.postMessage = toNative;
  return { bridge, nativeBridge: page.nativeBridge! };
}

const cycle: Record<string, unknown> = {};
cycle.self = cycle;
const unencodable = [
  ['a cycle', cycle],
  ['a BigInt', BigInt(1)],
] as const;

describe('createBridge', () => {
  afterEach(() => jest.useRealTimers());

  it('injects a page client that runs on its own', async () => {
    const { page, sent, transport } = runPage(setup().connection.script);
    page.nativeBridge?.handle('double', (n) => n * 2);
    const doc = sent[0]?.doc;
    transport.onmessage?.({
      data: JSON.stringify({ id: 'n1', kind: 'call', method: 'double', params: 4, doc }),
    });
    await Promise.resolve();
    expect(sent.map((m) => [m.kind, m.value])).toEqual([
      ['ready', undefined],
      ['result', 8],
    ]);
  });

  it('gives the page client the bridge timeout', async () => {
    jest.useFakeTimers();
    const { page } = runPage(setup(2500).connection.script);
    const call = page.nativeBridge?.call('slow');
    jest.advanceTimersByTime(2500);
    await expect(call).rejects.toMatchObject({ code: 'timeout' });
  });

  it('queues messages until the page is ready', () => {
    const { bridge, sent, fromPage } = setup();
    bridge.emit('hello', 1);
    expect(sent).toEqual([]);
    fromPage({ kind: 'ready' });
    expect(sent).toEqual([{ doc: 'd1', kind: 'event', event: 'hello', params: 1 }]);
  });

  it("passes the caller's origin, as native gave it, to handlers and listeners", async () => {
    const { bridge, connection, sent } = setup();
    const senders: unknown[] = [];
    bridge.handle('who', (_, sender) => senders.push(sender));
    bridge.on('hi', (_, sender) => senders.push(sender));
    const call = { id: 'p1', doc: 'd1', kind: 'call', method: 'who', origin: 'https://evil.test' };
    connection.receive({ message: JSON.stringify(call), origin: 'https://example.com:8443' });
    connection.receive({
      message: JSON.stringify({ doc: 'd1', kind: 'event', event: 'hi' }),
      origin: 'https://a.example.com',
    });
    await flush();
    expect(senders).toEqual([
      { origin: 'https://example.com:8443' },
      { origin: 'https://a.example.com' },
    ]);
    expect(sent[0]).toMatchObject({ id: 'p1', kind: 'result' });
  });

  it('rejects a call with the page error', async () => {
    const { bridge, sent, fromPage } = setup();
    fromPage({ kind: 'ready' });
    const result = bridge.call('sum');
    fromPage({ id: sent[0]!.id, kind: 'error', error: { code: 'not_found', message: 'no sum' } });
    await expect(result).rejects.toMatchObject({ code: 'not_found', message: 'no sum' });
  });

  it('times out an unanswered call', async () => {
    jest.useFakeTimers();
    const { bridge, fromPage } = setup(500);
    fromPage({ kind: 'ready' });
    const result = bridge.call('slow');
    jest.advanceTimersByTime(500);
    await expect(result).rejects.toMatchObject({ code: 'timeout' });
  });

  it('takes a per-call timeout, 0 or Infinity for none, clamped to what setTimeout takes', async () => {
    jest.useFakeTimers();
    const { bridge, sent, fromPage } = setup(500);
    fromPage({ kind: 'ready' });
    const short = bridge.call('a', undefined, { timeoutMs: 100 });
    const none = bridge.call('b', undefined, { timeoutMs: 0 });
    const infinite = bridge.call('c', undefined, { timeoutMs: Infinity });
    const huge = bridge.call('d', undefined, { timeoutMs: 2 ** 40 });
    jest.advanceTimersByTime(100);
    await expect(short).rejects.toMatchObject({ code: 'timeout' });
    jest.advanceTimersByTime(60_000);
    for (const [i, call] of [none, infinite, huge].entries()) {
      fromPage({ id: sent[i + 1]!.id, kind: 'result', value: i });
      await expect(call).resolves.toBe(i);
    }
    await expect(bridge.call('e', undefined, { timeoutMs: NaN })).rejects.toThrow(/timeoutMs/);
  });

  it('rejects a bad bridge-wide timeout up front', () => {
    for (const timeoutMs of [NaN, -1, -Infinity])
      expect(() => createBridge({ allowedOrigins: ['*'], timeoutMs })).toThrow(/timeoutMs/);
    expect(() => createBridge({ allowedOrigins: ['*'], timeoutMs: Infinity })).not.toThrow();
  });

  it('throws when attached to a second WebView, and can be attached again after detach', () => {
    const { connection } = setup();
    expect(() => connection.attach(() => {})).toThrow(/already attached/);
    connection.detach();
    expect(() => connection.attach(() => {})).not.toThrow();
  });

  it("does not remove a newer handler when an older one's unsubscribe runs", async () => {
    const { bridge, sent, fromPage } = setup();
    const offOld = bridge.handle('m', () => 'old');
    bridge.handle('m', () => 'new');
    offOld();
    fromPage({ id: 'p1', kind: 'call', method: 'm' });
    await flush();
    expect(sent).toMatchObject([{ id: 'p1', kind: 'result', value: 'new' }]);
  });

  it('answers not_found once a handler is unsubscribed, without running it', async () => {
    const { bridge, sent, fromPage } = setup();
    const handler = jest.fn(() => 'answer');
    const off = bridge.handle('m', handler);
    off();
    fromPage({ id: 'p1', kind: 'call', method: 'm' });
    await flush();
    expect(handler).not.toHaveBeenCalled();
    expect(sent).toMatchObject([
      { id: 'p1', kind: 'error', error: { code: 'not_found', message: 'no handler for m' } },
    ]);
  });

  it('answers handler_error with the text of a thrown non-Error', async () => {
    const { bridge, sent, fromPage } = setup();
    bridge.handle('m', () => {
      // oxlint-disable-next-line no-throw-literal -- because a handler can throw anything
      throw 'nope';
    });
    fromPage({ id: 'p1', kind: 'call', method: 'm' });
    await flush();
    expect(sent).toMatchObject([
      { id: 'p1', kind: 'error', error: { code: 'handler_error', message: 'nope' } },
    ]);
  });

  it.each(unencodable)(
    "rejects the page's call with handler_error when the React Native handler returns %s",
    async (_, result) => {
      const { bridge, nativeBridge } = connectedPage();
      bridge.handle('m', () => result);
      await expect(nativeBridge.call('m')).rejects.toMatchObject({ code: 'handler_error' });
    }
  );

  it.each(unencodable)(
    "rejects React Native's call with handler_error when the page handler returns %s",
    async (_, result) => {
      const { bridge, nativeBridge } = connectedPage();
      nativeBridge.handle('m', () => result);
      await expect(bridge.call('m')).rejects.toMatchObject({ code: 'handler_error' });
    }
  );

  it('rejects calls in flight when a new page becomes ready', async () => {
    const { bridge, fromPage } = setup();
    fromPage({ kind: 'ready' });
    const result = bridge.call('slow');
    fromPage({ kind: 'ready' });
    await expect(result).rejects.toMatchObject({ code: 'navigated' });
  });

  it('answers page calls with the handler result or a structured error', async () => {
    const { bridge, sent, fromPage } = setup();
    fromPage({ kind: 'ready' });
    bridge.handle('echo', (params) => params);
    bridge.handle('fail', () => {
      throw new Error('boom');
    });
    fromPage({ id: 'p1', kind: 'call', method: 'echo', params: { x: 1 } });
    fromPage({ id: 'p2', kind: 'call', method: 'fail' });
    fromPage({ id: 'p3', kind: 'call', method: 'missing' });
    await flush();
    expect([...sent].sort((a, b) => a.id!.localeCompare(b.id!))).toEqual([
      { id: 'p1', doc: 'd1', kind: 'result', value: { x: 1 } },
      {
        id: 'p2',
        doc: 'd1',
        kind: 'error',
        error: { code: 'handler_error', message: 'boom' },
      },
      {
        id: 'p3',
        doc: 'd1',
        kind: 'error',
        error: { code: 'not_found', message: 'no handler for missing' },
      },
    ]);
  });

  it('answers a page call made before the page is ready', async () => {
    const { bridge, sent, fromPage } = setup();
    bridge.handle('echo', (params) => params);
    fromPage({ id: 'p1', kind: 'call', method: 'echo', params: 7 });
    await flush();
    expect(sent).toEqual([{ id: 'p1', doc: 'd1', kind: 'result', value: 7 }]);
  });

  it('delivers page events to listeners until unsubscribed', () => {
    const { bridge, fromPage } = setup();
    const seen: unknown[] = [];
    const off = bridge.on('scrolled', (payload) => seen.push(payload));
    fromPage({ kind: 'event', event: 'scrolled', params: 1 });
    off();
    fromPage({ kind: 'event', event: 'scrolled', params: 2 });
    expect(seen).toEqual([1]);
  });

  it("runs an event's other listeners when one throws, and reports the throw as an unhandled rejection", () => {
    const { bridge, fromPage } = setup();
    const reported: unknown[] = [];
    jest.spyOn(Promise, 'reject').mockImplementation((reason: unknown) => {
      reported.push(reason);
      return new Promise<never>(() => {});
    });
    const seen: number[] = [];
    const failure = new Error('listener failed');
    bridge.on('tick', (payload) => {
      seen.push(payload as number);
      throw failure;
    });
    bridge.on('tick', (payload) => seen.push((payload as number) * 10));
    fromPage({ kind: 'event', event: 'tick', params: 1 });
    jest.restoreAllMocks();
    expect(seen).toEqual([1, 10]);
    expect(reported).toEqual([failure]);
  });

  it('rejects calls immediately once native reports the bridge unavailable', async () => {
    const { bridge, connection } = setup();
    const inFlight = bridge.call('queued');
    connection.receive({ unavailable: true });
    await expect(inFlight).rejects.toMatchObject({ code: 'unavailable' });
    await expect(bridge.call('later')).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('sends calls made before the first page to it, without rejecting them', async () => {
    const { bridge, sent, fromPage } = setup();
    const result = bridge.call('early');
    fromPage({ kind: 'ready' });
    fromPage({ id: sent[0]?.id, kind: 'result', value: 7 });
    await expect(result).resolves.toBe(7);
    expect(sent).toMatchObject([{ kind: 'call', method: 'early' }]);
  });

  it('does not carry messages queued for a page that never became ready to the next one', async () => {
    const { bridge, connection, sent, fromPage } = setup();
    fromPage({ kind: 'ready' });
    connection.receive({ navigated: true });
    bridge.emit('stale', 1);
    const call = bridge.call('stale');
    connection.receive({ navigated: true });
    await expect(call).rejects.toMatchObject({ code: 'unavailable' });
    bridge.emit('fresh', 2);
    fromPage({ kind: 'ready' });
    expect(sent).toEqual([{ doc: 'd1', kind: 'event', event: 'fresh', params: 2 }]);
  });

  it('sends messages made between a crash and the reload to the reloaded page', async () => {
    const { bridge, connection, sent, fromPage } = setup();
    fromPage({ kind: 'ready' });
    connection.receive({ crashed: true });
    bridge.emit('after', 1);
    const call = bridge.call('after');
    connection.receive({ navigated: true });
    fromPage({ kind: 'ready' });
    expect(sent).toMatchObject([
      { kind: 'event', event: 'after' },
      { kind: 'call', method: 'after' },
    ]);
    fromPage({ id: sent[1]?.id, kind: 'result', value: 1 });
    await expect(call).resolves.toBe(1);
  });

  it('does not send a queued call that already timed out', async () => {
    jest.useFakeTimers();
    const { bridge, sent, fromPage } = setup();
    const result = bridge.call('early');
    jest.runAllTimers();
    await expect(result).rejects.toMatchObject({ code: 'timeout' });
    fromPage({ kind: 'ready' });
    expect(sent).toEqual([]);
  });

  it('rejects a queued message JSON cannot encode at the caller, and still sends the rest', async () => {
    const { bridge, sent, fromPage } = setup(0);
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await expect(bridge.call('bad', cyclic)).rejects.toThrow(TypeError);
    expect(() => bridge.emit('bad', 1n)).toThrow(TypeError);
    bridge.emit('good', 1);
    fromPage({ kind: 'ready' });
    expect(sent).toEqual([{ doc: 'd1', kind: 'event', event: 'good', params: 1 }]);
  });

  it.each([
    ['call', 'value', false],
    ['call', 'cycle', false],
    ['event', 'value', false],
    ['event', 'cycle', false],
    ['call', 'value', true],
    ['call', 'cycle', true],
    ['event', 'value', true],
    ['event', 'cycle', true],
  ] as const)(
    'snapshots a %s payload before a later %s mutation (already ready: %s)',
    async (target, mutation, ready) => {
      const { bridge, sent, fromPage } = setup(0);
      if (ready) fromPage({ kind: 'ready' });
      const payload: { nested: { value: number; self?: unknown } } = { nested: { value: 1 } };
      if (target === 'event') bridge.emit('before', payload);
      const a = bridge.call('A', target === 'call' ? payload : undefined);
      const b = bridge.call('B');
      if (mutation === 'value') payload.nested.value = 2;
      else payload.nested.self = payload;
      if (!ready) expect(() => fromPage({ kind: 'ready' })).not.toThrow();
      expect(sent[0]).toMatchObject({ params: { nested: { value: 1 } } });
      expect(sent).toHaveLength(target === 'event' ? 3 : 2);
      for (const message of sent)
        if (message.kind === 'call')
          fromPage({ id: message.id, kind: 'result', value: message.method });
      await expect(Promise.all([a, b])).resolves.toEqual(['A', 'B']);
    }
  );

  it.each([false, true])('encodes a custom payload once (already ready: %s)', async (ready) => {
    const { bridge, sent, fromPage } = setup(0);
    if (ready) fromPage({ kind: 'ready' });
    const encode = jest.fn(() => ({ value: 1 }));
    const call = bridge.call('custom', { toJSON: encode });
    encode.mockImplementation(() => {
      throw new Error('must not encode again');
    });
    if (!ready) expect(() => fromPage({ kind: 'ready' })).not.toThrow();
    expect(encode).toHaveBeenCalledTimes(1);
    expect(sent[0]).toMatchObject({ params: { value: 1 } });
    fromPage({ id: sent[0]?.id, kind: 'result', value: 'answer' });
    await expect(call).resolves.toBe('answer');
  });

  it.each([
    ['1e400', Infinity],
    ['-0', -0],
  ] as const)('preserves raw JSON %s in queued calls and events', async (text, value) => {
    const { bridge, sent, fromPage } = setup(0);
    const payload = (JSON as typeof JSON & { rawJSON(value: string): unknown }).rawJSON(text);
    const call = bridge.call('raw', payload);
    bridge.emit('raw', payload);
    fromPage({ kind: 'ready' });
    expect(sent).toHaveLength(2);
    for (const message of sent) expect(message).toMatchObject({ params: value });
    fromPage({ id: sent[0]?.id, kind: 'result', value: 'answer' });
    await expect(call).resolves.toBe('answer');
  });

  it('rejects only the oldest queued call with unavailable when the queue is full', async () => {
    const { bridge, sent, fromPage } = setup(0);
    const first = bridge.call('first');
    for (let i = 0; i < 999; i++) bridge.emit('event', i);
    void bridge.call('second');
    await expect(first).rejects.toMatchObject({ code: 'unavailable' });
    fromPage({ kind: 'ready' });
    expect(sent).toHaveLength(1000);
    expect(sent.filter((m) => m.kind === 'call').map((m) => m.method)).toEqual(['second']);
  });
});

describe('createBridge document token', () => {
  it.each(['', 'quoted"token', 'back\\slash', 'page"\\token'])(
    'escapes a queued message document token %j',
    async (doc) => {
      const { bridge, sent, fromPage } = setup(0);
      const call = bridge.call('queued', { nested: { value: 1 } });
      bridge.emit('queued', 2);
      fromPage({ kind: 'ready', doc });
      expect(sent).toEqual([
        { id: 'n1', kind: 'call', method: 'queued', params: { nested: { value: 1 } }, doc },
        { kind: 'event', event: 'queued', params: 2, doc },
      ]);
      fromPage({ id: sent[0]?.id, kind: 'result', value: 'answer', doc });
      await expect(call).resolves.toBe('answer');
    }
  );

  it("sends to the document that said ready, and answers a page's call with that caller's token", async () => {
    const { bridge, sent, fromPage, connection } = setup();
    bridge.handle('echo', (params) => params);
    fromPage({ id: 'p1', doc: 'early', kind: 'call', method: 'echo', params: 1 });
    await flush();
    bridge.emit('queued', 1);
    fromPage({ doc: 'first', kind: 'ready' });
    connection.receive({ navigated: true });
    bridge.emit('next', 2);
    fromPage({ doc: 'second', kind: 'ready' });
    expect(sent.map((m) => [m.kind, m.doc])).toEqual([
      ['result', 'early'],
      ['event', 'first'],
      ['event', 'second'],
    ]);
  });

  it('drops a page message without a token, with a warning', () => {
    const { bridge, sent, connection } = setup();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: unknown[] = [];
    bridge.emit('hello');
    bridge.on('x', (payload) => seen.push(payload));
    connection.receive({
      message: JSON.stringify({ kind: 'ready' }),
      origin: 'https://example.com',
    });
    connection.receive({
      message: JSON.stringify({ kind: 'event', event: 'x' }),
      origin: 'https://example.com',
    });
    expect(sent).toEqual([]);
    expect(seen).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });
});
