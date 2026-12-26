# Troubleshooting

Symptoms, their usual causes in this package, and the API reference entry that has the full rule.

## Read the warnings first

The core skips what it can't apply and says so, instead of failing. Its warnings are `console.warn` messages that start
with `[react-native-minimal-webview]`, so they show wherever your app's JS logs do. A few go to the device log only: on
Android under the logcat tag `MinimalWebView`, on iOS to Xcode's console and the Console app.

For a navigation, [`onNavigation`][onnavigation] reports each decision and the index of the rule that made it:
`onNavigation={({ url, action, rule }) => console.log(action, url, rule)}`.

## `window.nativeBridge` is undefined

- The page's origin isn't in the bridge's [`allowedOrigins`][allowedorigins]. `https://*.example.com` matches subdomains
  only, not `https://example.com`. `await ref.current?.evaluate('location.origin')` shows the page's origin.
- The page is an `html` source without `baseUrl`, so its origin is opaque, which only `'*'` matches. Give it a
  `baseUrl` on an allowed origin.
- The script runs in an iframe. Only the main frame gets the bridge.
- The WebView has no [`bridge`][bridge] prop.
- Android System WebView is older than 101, and a warning says so.
  [Check the device's version](android-system-webview.md#check-a-devices-webview).

## A link does nothing, or opens outside the app

- No rule matched it, so it was blocked. `onNavigation` reports `block` with [`rule: null`][rule]. Your
  [`navigationRules`][navigationrules] replace [`defaultNavigationRules`][defaultnavigationrules] unless you spread
  them in.
- It goes to another scheme (`myapp:`, `tel:`) without a user gesture, which the default rules block. The common case
  is a redirect to `myapp://callback` at the end of a sign-in. Add `{ scheme: ['myapp'], action: 'external' }` before
  the defaults.
- A host wildcard skipped the bare domain. List both `example.com` and `*.example.com`.
- A malformed rule blocks every navigation that reaches it. A warning names it in development.
- A script opened a new window without a user gesture, and `onNavigation` reports nothing.
  [`newWindow`][newwindow] names the setting that lets such a window reach the rules.
- An `external` rule matched it first, such as `{ scheme: ['http', 'https'], action: 'external' }` placed before the
  rule for your own site. `onNavigation` reports `external` and the rule's index.
- On iOS a tapped universal link loads in place when a rule allows it. An `external` rule for its host opens the app
  that claims it.

## The camera, microphone or location is denied

- Android denies every request without [`onPermissionRequest`][onpermissionrequest].
- The OS permission is missing. Answering true doesn't grant it, so ask the OS first.
  [`onPermissionRequest`][onpermissionrequest] lists the Info.plist keys and Android permissions each request needs.
- The request comes from an iframe or from a page with an opaque origin, which are denied without asking. On Android an
  iframe on the main frame's origin is asked about.
- On iOS, location never reaches `onPermissionRequest`, because WebKit shows its own prompt.

## A download does nothing

- There is no [`onDownload`][ondownload] prop, so the download left the app or was dropped.
- With it, on Android, the download fails or saves the server's login page. [`onDownload`][ondownload] lists what
  Android's second fetch of the file leaves out.

## A setting has no effect

- The key was skipped with a warning, because its value doesn't fit the property's type or the device's iOS or WebView
  lacks it.
- It is `ios.webView.customUserAgent` or `android.settings.userAgentString`, and the [`userAgent`][useragent] prop is
  set. The prop wins.
- It is an [`ios.webpagePreferences`][iossettings] key, which applies from the next navigation.
- It is `webView.opaque`, or another property UIKit declares without runtime metadata.
  [`IOSSettings`][iossettings] says how to set it.
- It is Android's `webContentsDebuggingEnabled`, which is process-wide. Use
  [`AndroidWebView.setWebContentsDebuggingEnabled`][debugging].

## The page reloads, or the navigation state starts over

- The `bridge` prop got a new bridge. `createBridge` inside the component makes one on every render, so wrap it in
  `useMemo`. A warning says so in development.
- A value in [`ios.configuration`][iossettings] changed.
- The renderer crashed and the core reloaded the page. [`onProcessGone`][onprocessgone] reports it.

## A bridge call or `evaluate` rejects during a load

An app-side [`bridge.call`][bridgecall] made before the WebView mounts waits to be sent until the page is ready, then
can resolve with the page's reply. The timeout starts when you call it: if it expires while the call is queued, the
call rejects with `timeout` and isn't sent later. If the view unmounts while the call is still queued, it rejects with
`unavailable`. If the call was sent and is still waiting for a reply when the page navigates or the view unmounts,
it rejects with `navigated`.

Unlike a bridge call, [`ref.evaluate`][evaluate] needs a WebView handle. Check `ref.current` before calling it: it's
`null` before mount, and a handle kept after unmount rejects with `unavailable`. An evaluation still running when
the page navigates rejects with `navigated`. On Android, an evaluation can reject with `script_error` if the WebView
core isn't ready for the page yet. If your script needs the loaded page, run it from
[`onLoadEnd`][onloadend]. [`ErrorCode`][errorcode] explains when a retry is safe.

## An injected script doesn't run, or fails

- The frame's origin isn't in the script's [`origins`][injectedscript], or the frame is an iframe and the script has no
  `allFrames`.
- It touches `document.body`, which doesn't exist yet when the script runs at document start. Wait for
  `DOMContentLoaded`.
- The page can't see what the script declared. Without `'*'` in `origins` the code runs inside a function, so put what
  the page should see on `window`.
- Android System WebView is older than 101.

[onnavigation]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#onnavigation
[allowedorigins]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/BridgeOptions/#allowedorigins
[bridge]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#bridge
[newwindow]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/NavigationRule/#newwindow
[navigationrules]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#navigationrules
[defaultnavigationrules]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/variables/defaultNavigationRules/
[onpermissionrequest]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#onpermissionrequest
[ondownload]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#ondownload
[iossettings]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/IOSSettings/
[debugging]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/namespaces/AndroidWebView/functions/setWebContentsDebuggingEnabled/
[onprocessgone]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#onprocessgone
[injectedscript]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/InjectedScript/
[useragent]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#useragent
[rule]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/NavigationEvent/
[bridgecall]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/Bridge/#call
[evaluate]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/WebViewRef/#evaluate
[onloadend]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/interfaces/WebViewProps/#onloadend
[errorcode]: https://rasmuskard.github.io/react-native-minimal-webview/typescript/react-native-minimal-webview/type-aliases/ErrorCode/
