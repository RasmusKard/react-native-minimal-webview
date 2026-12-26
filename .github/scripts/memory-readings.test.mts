import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(
  new URL('../../example/test-pages/harness.js', import.meta.url),
  'utf8'
);
const androidApp = 'P 101 expo.modules.minimalwebview.example  \n TOTAL PSS: 1000\n WebViews: 1\n';
const androidRenderer = 'P 102 com.android.webview:sandboxed_process0  \n TOTAL PSS: 500\n';
const iosRenderer = 'com.apple.WebKit.WebContent [102]: 64-bit    Footprint: 512000 B\n';

for (const platform of ['android', 'ios']) {
  const app =
    platform === 'android' ? androidApp : 'APP 101\napp [101]: 64-bit    Footprint: 1024000 B\n';
  const renderer = platform === 'android' ? androidRenderer : iosRenderer;
  for (const stdout of ['', 'unrecognized output', renderer, `APP 101\n${renderer}`]) {
    test(`${platform}: rejects missing app reading ${JSON.stringify(stdout)}`, () => {
      assert.equal(memoryResponse(platform, stdout).status, 500);
    });
  }
  test(`${platform}: retains app and renderer readings`, () => {
    const response = memoryResponse(platform, app + renderer);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).totalKb, 1500);
  });
  test(`${platform}: accepts app alone, including zero`, () => {
    assert.equal(JSON.parse(memoryResponse(platform, app).body).totalKb, 1000);
    assert.equal(
      JSON.parse(memoryResponse(platform, app.replace(/1000|1024000/, '0')).body).totalKb,
      0
    );
  });
  test(`${platform}: propagates command failure`, () => {
    const response = memoryResponse(platform, app + renderer, new Error('command failed'));
    assert.equal(response.status, 500);
    assert.equal(response.body, 'command failed');
  });
}
for (const name of [
  'reactnativeminimalwebviewexample',
  'reactnativeminimalwebviewexampl',
  'reactnativemini',
]) {
  test(`ios: accepts discovered PID with display name ${name}`, () => {
    const response = memoryResponse(
      'ios',
      `APP 101\n${name} [101]: 64-bit    Footprint: 1024000 B\n${iosRenderer}`
    );
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).totalKb, 1500);
  });
}
test('ios: discovery supplies app PID and footprint arguments', () => {
  const command = memoryResponse('ios', '').command;
  const stdout = execFileSync(
    'sh',
    [
      '-c',
      `
    pgrep() { case "$*" in -d,*) echo 100;; *WebKit*) echo 102;; */reactnativeminimalwebviewexample.app/*) echo 101;; *) return 1;; esac; }
    footprint() { printf 'args %s\\n' "$*"; }
    ${command[1][1]}
  `,
    ],
    { encoding: 'utf8' }
  );
  assert.equal(stdout, 'APP 101\nargs --noCategories -f bytes -p 101 -p 102\n');
});
test('ios: empty discovery never invokes footprint', () => {
  const command = memoryResponse('ios', '').command;
  assert.throws(
    () =>
      execFileSync(
        'sh',
        [
          '-c',
          `
    pgrep() { return 1; }
    footprint() { echo 'unexpected footprint'; exit 99; }
    ${command[1][1]}
  `,
        ],
        { encoding: 'utf8' }
      ),
    (error: unknown) => {
      const failure = error as { status: number; stdout: string };
      assert.equal(failure.status, 1);
      assert.equal(failure.stdout, '');
      return true;
    }
  );
});

function memoryResponse(platform: string, stdout: string, error: Error | null = null) {
  const module = { exports: {} as { handleHarness: (...args: unknown[]) => void } };
  let command: [string, string[]] = ['', []];
  runInNewContext(source, {
    module,
    require: (name: string) => {
      assert.equal(name, 'child_process');
      return {
        execFile: (
          cmd: string,
          args: string[],
          done: (error: Error | null, stdout: string) => void
        ) => {
          command = [cmd, args];
          done(error, stdout);
        },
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
  return { ...response, command };
}
