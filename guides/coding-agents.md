# Coding agents

Coding agents often write react-native-webview props for this package. This page has a block for your app's
`AGENTS.md` (or `CLAUDE.md`) that points them to the docs of the installed version and lists the mistakes to avoid.

## Add the block

Paste this block into the file:

```markdown
<!-- BEGIN:react-native-minimal-webview -->

## react-native-minimal-webview

This is not react-native-webview, and most of its props have another name or form here. The docs for the installed
version are in `node_modules/react-native-minimal-webview/`: `README.md`, `guides/`, and the doc comments in
`build/types.d.ts`.

- ❌ react-native-webview props (`onMessage`, `injectedJavaScript`, `onShouldStartLoadWithRequest`, `bounces`) ✅ their counterparts in `guides/migrating-from-react-native-webview.md`
- ❌ `ref.current?.get('canGoBack')` ✅ `get('settings.textZoom')`: `root.key` of a platform object, picked by `Platform.OS`. The navigation state is `useWebViewState(ref)`: `guides/platform-apis.md`
- ❌ `createBridge()` inside a component, which recreates the WebView ✅ at module scope or in `useMemo`: `guides/troubleshooting.md`
- ❌ `navigationRules={[rule]}`, which drops the defaults ✅ `navigationRules={[rule, ...defaultNavigationRules]}`: `guides/troubleshooting.md`
- ❌ `window.nativeBridge` on an origin outside `allowedOrigins`, or on an `html` source without `baseUrl` ✅ add the origin, or a `baseUrl` on an allowed origin: `guides/troubleshooting.md`
- ❌ statements in `evaluate('…; true;')` ✅ an expression, as `evaluate('document.title')`, or the statements in `(() => { … })()`: `guides/migrating-from-react-native-webview.md`
- ❌ running the app in Expo Go ✅ a development build: `README.md#when-to-use-something-else`
- To migrate from react-native-webview, follow `skills/migrate-from-react-native-webview/SKILL.md`.

<!-- END:react-native-minimal-webview -->
```

## Update the block

After you update the package, compare your block with the one in
`node_modules/react-native-minimal-webview/guides/coding-agents.md`, which matches the installed version. If they
differ, replace everything between the two markers.
