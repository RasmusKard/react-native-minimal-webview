import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { ModuleKind, transpileModule } from 'typescript';

const harnessSource = readFileSync(
  new URL('../../example/test-pages/harness.js', import.meta.url),
  'utf8'
);
const perfSource = transpileModule(
  readFileSync(new URL('../../example/suites/perf.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ModuleKind.CommonJS } }
).outputText;
const outputs = {
  android: {
    app: 'P 101 expo.modules.minimalwebview.example\n TOTAL PSS: 1000\n',
    renderer: 'P 102 com.android.webview:sandboxed_process0\n TOTAL PSS: 500\n',
  },
  ios: {
    app: 'reactnativeminimalwebviewexample [101]: 64-bit\n Footprint: 1024000 B\n',
    renderer: 'com.apple.WebKit.WebContent [102]: 64-bit\n Footprint: 512000 B\n',
  },
};
type Platform = keyof typeof outputs;
type CommandResult = { stdout: string; error?: Error };

for (const platform of ['android', 'ios'] as const) {
  const valid = { stdout: outputs[platform].app + outputs[platform].renderer };
  const invalid: Record<string, CommandResult> = {
    empty: { stdout: '' },
    unrecognized: { stdout: 'command succeeded but this is not memory output' },
    'renderer-only': { stdout: outputs[platform].renderer },
    'command error': { stdout: valid.stdout, error: new Error('command failed') },
  };
  test(`${platform}: an app reading needs no renderer`, () => {
    const response = memoryResponse(platform, { stdout: outputs[platform].app });
    assert.equal(response.status, 200);
    const memory = JSON.parse(response.body);
    assert.equal(memory.totalKb, 1000);
    assert.equal(memory.processes.length, 1);
  });
  test(`${platform}: equal totals with app readings pass`, async () => {
    const result = await comparison(platform, [valid, valid, valid], [valid, valid, valid]);
    assert.equal(result.passed, true);
    assert.equal(result.memory.perInstanceKb, 0);
  });
  for (const [kind, bad] of Object.entries(invalid)) {
    test(`${platform}: ${kind} output is a failed memory response`, () => {
      const response = memoryResponse(platform, bad);
      assert.equal(response.status, 500);
      if (bad.error) assert.equal(response.body, bad.error.message);
    });
    for (const phase of ['one', 'five', 'both']) {
      test(`${platform}: all ${kind} reads in ${phase} fail comparison`, async () => {
        const one = phase === 'five' ? valid : bad;
        const five = phase === 'one' ? valid : bad;
        const result = await comparison(platform, [one, one, one], [five, five, five]);
        assert.equal(result.passed, false);
        assert.equal(result.memory.perInstanceKb, null);
      });
    }
    for (const phase of ['one', 'five']) {
      test(`${platform}: one ${kind} read in ${phase} retains two valid reads`, async () => {
        const one = phase === 'one' ? bad : valid;
        const five = phase === 'five' ? bad : valid;
        const result = await comparison(platform, [one, valid, valid], [five, valid, valid]);
        assert.equal(result.passed, true);
        assert.equal(result.memory.perInstanceKb, 0);
      });
    }
  }
}

async function comparison(platform: Platform, one: CommandResult[], five: CommandResult[]) {
  const pending = { one: [...one], five: [...five] };
  let phase: 'one' | 'five' = 'one';
  const measured = {
    passed: false,
    memory: { perInstanceKb: undefined as number | null | undefined },
  };
  const module = {
    exports: {} as { measureMemoryOnCleanHeap: (h: unknown, r: unknown) => Promise<void> },
  };
  runInNewContext(`${perfSource}\nexports.measureMemoryOnCleanHeap = measureMemoryOnCleanHeap;`, {
    exports: module.exports,
    require: (name: string) => {
      if (name === 'expo') return { requireNativeModule: () => ({}) };
      if (name === 'react-native') return { Platform: { OS: platform } };
      if (name === '../harness/helpers') return { sleep: async () => {}, openPage: async () => {} };
      return {};
    },
    fetch: async () => {
      const next = pending[phase].shift();
      assert.ok(next, `unexpected ${phase} memory read`);
      const response = memoryResponse(platform, next);
      return { ok: response.status === 200, json: async () => JSON.parse(response.body) };
    },
  });
  await module.exports.measureMemoryOnCleanHeap(
    {
      pages: 'http://fixture',
      setExtraWebViews: (count: number) => (phase = count ? 'five' : 'one'),
    },
    {
      check: (_name: string, passed: boolean, memory: typeof measured.memory) => {
        measured.passed = passed;
        measured.memory = memory;
      },
      info: () => {},
    }
  );
  assert.equal(pending.one.length + pending.five.length, 0);
  return measured;
}

function memoryResponse(platform: Platform, result: CommandResult) {
  const module = { exports: {} as { handleHarness: (...args: unknown[]) => void } };
  runInNewContext(harnessSource, {
    module,
    require: (name: string) => {
      assert.equal(name, 'child_process');
      return {
        execFile: (
          _cmd: string,
          _args: string[],
          done: (error: Error | null, stdout: string) => void
        ) => done(result.error ?? null, result.stdout),
      };
    },
  });
  const response = {
    status: 200,
    body: '',
    writeHead(status: number) {
      this.status = status;
      return this;
    },
    end(body: string) {
      this.body = body;
      return this;
    },
  };
  module.exports.handleHarness(
    {},
    response,
    new URL(`http://fixture/driver/memory?platform=${platform}`)
  );
  return response;
}
