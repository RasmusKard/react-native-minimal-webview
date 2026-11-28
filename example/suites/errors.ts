import { Platform } from 'react-native';

import {
  clearEvents,
  errorOf,
  failFrom,
  fresh,
  idle,
  nextEntry,
  openPage,
  poll,
  sleep,
  tapLink,
  waitFor,
  waitForLoad,
  happens,
} from '../harness/helpers';
import { WEBVIEW, type Harness, type Reporter } from '../harness/runner';
import { HTTPS } from '../pages';

export async function errors(h: Harness, r: Reporter) {
  await openPage(h, fresh(h, '/'));
  /** Runs `act`, then waits for the next load to end: its outcome, or 'no end' after `ms`. */
  const outcomeOf = async (act: () => unknown, ms = 10000) =>
    (await nextEntry(h.events.outcomes, act, undefined, ms)) ?? 'no end';

  clearEvents(h);
  const unreachable = 'http://localhost:8099/nothing';
  h.loadSource({ uri: unreachable });
  const gotNetwork = await happens(waitFor(h, () => h.events.errors.length > 0, 10000));
  await waitFor(h, idle, 5000);
  await sleep(500);
  const network = h.events.errors[0];
  r.check('network error', gotNetwork && network?.kind === 'network', network);
  r.check('url is the failed url', h.state().url === unreachable, h.state());
  r.check(
    'onLoadEnd of a failed load has the failed url',
    h.events.loadEnds[0]?.url === unreachable,
    h.events.loadEnds
  );
  r.check(
    'a failed load ends once, as failed',
    JSON.stringify(h.events.outcomes) === '["failed"]',
    { loads: h.events.loads, outcomes: h.events.outcomes }
  );
  r.check(
    'the error screen is shown after a failure',
    await happens(waitFor(h, () => h.events.overlay.error, 3000))
  );

  clearEvents(h);
  const notFound = await outcomeOf(() => h.loadSource({ uri: fresh(h, '/status/404') }));
  await waitFor(h, () => h.events.errors.length > 0, 3000);
  const http = h.events.errors[0];
  r.check(
    'http error with the status code',
    http?.kind === 'http' && http.statusCode === 404,
    http
  );
  r.check('an http error is the only error', h.events.errors.length === 1, h.events.errors);
  r.check('a 404 page ends as finished', notFound === 'finished', notFound);
  r.check(
    'the error screen goes away on the next load',
    await happens(waitFor(h, () => !h.events.overlay.error, 3000))
  );

  clearEvents(h);
  await openPage(h, fresh(h, '/subresource-404.html'));
  await sleep(1000);
  r.check('subresource 404s are not reported', h.events.errors.length === 0, h.events.errors);
  r.check(
    'a clean load ends as finished',
    JSON.stringify(h.events.outcomes) === '["finished"]',
    h.events.outcomes
  );

  const stopped = await outcomeOf(async () => {
    h.loadSource({ uri: fresh(h, '/slow?ms=3000') });
    await poll(() => h.state().loading, 1000, 50);
    h.ref.current?.stopLoading();
  }, 5000);
  r.since(
    WEBVIEW.navigationListener,
    'a stopped load ends as cancelled',
    stopped === 'cancelled',
    stopped
  );
  clearEvents(h);
  h.loadSource({ uri: fresh(h, '/slow?ms=3000') });
  await poll(() => h.state().loading, 1000, 50);
  const newer = fresh(h, '/');
  h.loadSource({ uri: newer });
  await waitFor(h, (s) => s.url === newer && idle(s), 10000);
  await sleep(500);
  const replaced = JSON.stringify({ loads: h.events.loads, outcomes: h.events.outcomes });
  const expectedReplaced =
    Platform.OS === 'ios'
      ? '{"loads":["start","end"],"outcomes":["finished"]}'
      : '{"loads":["start","end","start","end"],"outcomes":["cancelled","finished"]}';
  r.since(
    WEBVIEW.navigationListener,
    'a load replaced before it commits',
    replaced === expectedReplaced,
    replaced
  );
  const noContent = await outcomeOf(() => h.loadSource({ uri: fresh(h, '/status/204') }), 5000);
  const expected204 =
    Platform.OS === 'ios' && parseFloat(String(Platform.Version)) < 26.2 ? 'finished' : 'cancelled';
  r.since(
    WEBVIEW.navigationListener,
    `a 204 ends as ${expected204}`,
    noContent === expected204,
    noContent
  );
  h.setRules([
    { path: ['/blocked'], action: 'block' },
    { scheme: ['http', 'https'], action: 'allow' },
  ]);
  await sleep(300);
  const blocked = await outcomeOf(
    () => h.ref.current?.evaluate(`location.href = '/redirect?to=/blocked'`),
    5000
  );
  r.since(
    WEBVIEW.navigationListener,
    'a redirect the rules block ends as cancelled',
    blocked === 'cancelled',
    blocked
  );
  h.setRules(undefined);

  clearEvents(h);
  const flaky = `${h.pages}/flaky?key=${Date.now()}`;
  h.loadSource({ uri: flaky });
  await waitFor(h, () => h.events.errors.length > 0 && idle(h.state()), 10000);
  const unavailable = h.events.errors[0];
  r.check(
    '503 reported',
    unavailable?.kind === 'http' && unavailable.statusCode === 503,
    unavailable
  );
  h.events.outcomes.length = 0;
  h.ref.current?.reload();
  const reloaded = await happens(waitFor(h, () => h.events.outcomes.includes('finished'), 10000));
  r.check('reload after an error loads the page', reloaded && h.state().url === flaky, {
    outcomes: h.events.outcomes,
    state: h.state(),
  });
  r.check('the reload reports no new error', h.events.errors.length === 1, h.events.errors);

  clearEvents(h);
  const key = `retry${Date.now()}`;
  const dropping = `${h.pages}/drop?key=${key}`;
  await fetch(`${h.pages}/drop/set?key=${key}&fail=1`);
  h.loadSource({ uri: dropping });
  await waitFor(h, (s) => h.events.errors.length > 0 && s.url === dropping && idle(s), 10000);
  const dropped = h.events.errors[0];
  r.check(
    'a dropped connection is a network error',
    dropped?.kind === 'network' && h.state().outcome === 'failed',
    { dropped, state: h.state() }
  );
  await fetch(`${h.pages}/drop/set?key=${key}&fail=0`);
  const retried = await outcomeOf(() => h.ref.current?.reload());
  await waitFor(h, idle, 5000);
  r.check(
    'reload() after a network error loads the failed url',
    retried === 'finished' && h.state().url === dropping && h.events.errors.length === 1,
    { retried, state: h.state(), errors: h.events.errors }
  );

  const showsAndRetries = async (name: string, failed: string) => {
    await waitFor(h, idle, 5000);
    await sleep(500);
    r.check(`${name}: url is the failed url`, h.state().url === failed, h.state());
    clearEvents(h);
    const retried = await outcomeOf(() => h.ref.current?.reload());
    await sleep(500);
    const again = h.events.errors[0];
    r.check(
      `${name}: reload() retries the failed url`,
      retried === 'failed' &&
        again?.kind === 'ssl' &&
        again.url === failed &&
        h.state().url === failed,
      { retried, errors: h.events.errors, state: h.state() }
    );
  };

  const goTo = (url: string) => () =>
    h.ref.current?.evaluate(`location.href = ${JSON.stringify(url)}`);
  const tapped = `${HTTPS}/tapped`;
  const fromPage = () => openPage(h, fresh(h, '/'));
  const base = fresh(h, `${HTTPS}/base`);
  const fromHtml = () =>
    waitForLoad(
      h,
      () => h.loadSource({ html: '<p>html source</p>', baseUrl: base }),
      (s) => s.url === base && idle(s)
    );
  const htmlBase = "ssl error of a link to the html source's baseUrl";
  if (Platform.OS === 'android')
    r.skip(htmlBase, "Android takes a failed load of the html source's baseUrl for the source");
  for (const [name, from, go, failed] of [
    ['ssl error from the page', fromPage, goTo(`${HTTPS}/link`), `${HTTPS}/link`],
    ...(Platform.OS === 'ios' ? [[htmlBase, fromHtml, goTo(base), base] as const] : []),
    [
      'ssl error after a redirect',
      fromPage,
      goTo(`/redirect?to=${HTTPS}/redirected`),
      `${HTTPS}/redirected`,
    ],
    ['ssl error of a tapped link', fromPage, () => tapLink(h, r, tapped), tapped],
  ] as const) {
    await from();
    clearEvents(h);
    const error = await errorOf(h, go);
    r.check(name, error?.kind === 'ssl' && error.url === failed, error);
    await showsAndRetries(name, failed);
  }

  clearEvents(h);
  await nextEntry(
    h.events.outcomes,
    () => {
      h.ref.current?.reload();
      h.ref.current?.reload();
    },
    (outcome) => outcome === 'failed',
    10000
  );
  await waitFor(h, idle, 5000);
  r.check(
    'two reload() calls at once retry the failed url',
    h.state().url === tapped &&
      h.state().outcome === 'failed' &&
      h.events.errors.length > 0 &&
      h.events.errors.every((e) => e.kind === 'ssl' && e.url === tapped),
    { state: h.state(), errors: h.events.errors, outcomes: h.events.outcomes }
  );
  const reloadsPage = async (name: string, url: string) => {
    await h.ref.current?.evaluate('window.marker = 1');
    clearEvents(h);
    const reloaded = await outcomeOf(() => h.ref.current?.reload());
    const marker = await h.ref.current?.evaluate('window.marker ?? null');
    r.check(
      name,
      reloaded === 'finished' &&
        h.state().url === url &&
        marker === null &&
        h.events.errors.length === 0,
      { reloaded, marker, state: h.state(), errors: h.events.errors }
    );
  };
  const next = fresh(h, '/');
  await waitForLoad(h, goTo(next), (s) => s.url === next && idle(s));
  await reloadsPage('after a failed load, reload() reloads the page a later load committed', next);

  const hashed = `${await openPage(h, fresh(h, '/'))}#x`;
  await failFrom(h, 'hash');
  await h.ref.current?.evaluate(`location.hash = 'x'`);
  await waitFor(h, (s) => s.url === hashed, 5000);
  await reloadsPage(
    'after a failed load, a same-document navigation sets url, and reload() reloads that page',
    hashed
  );

  const pushed = await openPage(h, fresh(h, '/'));
  await h.ref.current?.evaluate(`history.pushState(null, '', location.href)`);
  await failFrom(h, 'back');
  await h.ref.current?.evaluate('history.back()');
  r.check(
    'after a failed load, history.back() to an entry with the same url sets url to the page',
    await happens(waitFor(h, (s) => s.url === pushed, 5000)),
    h.state()
  );
  await reloadsPage(
    'after a failed load, reload() reloads the same-url entry history.back() went to',
    pushed
  );

  const samePush = await openPage(h, fresh(h, '/'));
  await failFrom(h, 'push');
  await h.ref.current?.evaluate(`history.pushState(null, '', location.href)`);
  await reloadsPage(
    'after a failed load, pushState to the same url makes reload() reload the page',
    samePush
  );

  const frameEntry =
    'after a failed load, an iframe navigation that adds a history entry makes reload() reload the page';
  if (Platform.OS === 'android')
    r.skip(frameEntry, 'Android reports only main-frame navigations, so the failed load stays');
  else {
    const framed = await openPage(h, fresh(h, '/spa.html'));
    await failFrom(h, 'frame');
    await h.ref.current?.evaluate(`document.getElementById('f').src = '/?frame=2'`);
    await poll(() =>
      h.ref.current?.evaluate(
        `document.getElementById('f').contentWindow.location.search === '?frame=2' && ` +
          `document.getElementById('f').contentDocument.readyState === 'complete'`
      )
    );
    await reloadsPage(frameEntry, framed);
  }

  const first = fresh(h, `${HTTPS}/first`);
  clearEvents(h);
  h.loadSource({ uri: first });
  h.remount();
  await waitFor(h, () => h.events.errors.length > 0, 10000);
  await showsAndRetries('ssl error of the first load of a new WebView', first);
}
