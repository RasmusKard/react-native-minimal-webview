# Development

## Setup

- Node 26 (`.nvmrc`) and pnpm (`corepack enable` installs the version `package.json` names)
- Android: JDK 17 and the Android SDK, with an emulator
- iOS: Xcode and CocoaPods
- [Maestro](https://maestro.dev), which drives the on-device suites
- detekt, SwiftLint and Periphery: `brew install detekt swiftlint periphery`
- [uv](https://docs.astral.sh/uv/getting-started/installation/), which runs Zensical for the docs site

```sh
pnpm install
```

It installs the root, `extensions/` (the `@react-native-minimal-webview/extensions` package) and `example/`, which
`pnpm-workspace.yaml` lists.

`example/maestro/install.sh android <adb serial>` or `example/maestro/install.sh ios <simulator udid>` builds and
installs the example app, and generates `example/android` or `example/ios` the first time. The on-device suites run
only on an app installed this way, and only until a native source or an installed package changes. Then install the
app again.

Expo's packages, React and React Native must stay on the set of versions that one Expo SDK names, and the root and
`example/` must use the same set. Renovate moves both in one `Expo SDK <n>` PR, through the
[renovate-config-expo](https://github.com/RasmusKard/renovate-config-expo) preset in `renovate.json`. On an Expo SDK
upgrade, change `sdk-58` there. To move them by hand, run `pnpm exec expo install --fix -- --workspace-root` in the root
and `pnpm exec expo install --fix` in `example/`.

## Checks

```sh
# What the test workflow runs, for both packages: the TS tests, lint, type-checks, the build, TSDoc and the repo's
# consistency checks. The check script in package.json lists them.
pnpm run check
# Stryker on the files .config/stryker.config.json lists
pnpm run mutation
# The bridge protocol's TLA+ model in src/__tests__/bridge-model. --mutants also checks that each property catches a
# broken variant. The bridge-model workflow runs this when the model or this script changes, not when the bridge code
# does: change the model with the code.
node .github/scripts/check-bridge-model.mts --mutants
# Kotlin tests, and a compile of the extensions' Kotlin. -PmrwCoverage adds JaCoCo coverage.
(cd example/android && ./gradlew :react-native-minimal-webview:testDebugUnitTest :react-native-minimal-webview-extensions:compileDebugKotlin :sample-extension:compileDebugKotlin)
# Swift tests
ios/Tests/run.sh
detekt --input android/src/main,extensions --config .config/detekt.yml
swiftlint lint --config .config/swiftlint.yml
# Builds the example app, so it needs example/ios
periphery scan --config .config/periphery.yml
```

## Docs site

The `docs` workflow builds the site and deploys it to GitHub Pages on every push to `main`. `pnpm run docs` builds it
locally. It generates the API reference for TypeScript, Kotlin and Swift, and writes the site to `build/docs/site/site`.
The Kotlin and Swift references build the library, so `pnpm run docs` needs `example/android` and `example/ios`.
[rn-cross-platform-docs](https://github.com/RasmusKard/rn-cross-platform-docs#cli) describes how the site is laid out.

## On-device suites

Each suite is a file in `example/suites/`, listed in `names.ts`. The suites run inside the example app. One Maestro
flow, `example/maestro/suite.yaml`, does on the device what a suite asks for. To run them, start the test pages server
(`pnpm run test-pages`) and Metro (`pnpm exec expo start`) in `example/`, install the app, then:

```sh
example/maestro/run.sh android <adb serial>                  # every suite
example/maestro/run.sh ios <simulator udid> bridge network   # only the named ones
```

`run.sh` prints the failed checks. It saves the run's log to `$TMPDIR/harness-<platform>-<device>.log`, and a JUnit
report of its checks next to it, with `.xml` in place of `.log`. `example/maestro/self-test.sh <platform> <device>`
checks that a failing suite fails a run. To tell a flaky check from a regression, run `example/maestro/repeat.sh` on
the commits before and after a change. It runs suites a given number of times on a commit and counts how many runs
passed each check.

Run the app on one device per platform at a time, because every instance of a platform takes its suites from the same
queue.
A second checkout can run its suites beside the first, with its own Metro and test pages server. Set
`RCT_METRO_PORT`, `EXPO_PUBLIC_PAGES_PORT` and `EXPO_PUBLIC_PAGES_HTTPS_PORT` for both servers, `install.sh` and
`run.sh`. `run.sh` stops unless the servers on those ports serve its checkout, and points the app at its Metro.

The suites run a debug build, which R8 doesn't shrink, so they don't check `android/consumer-rules.pro`. After a change
to it, or to what `PlatformSettings.kt` finds by reflection, run the settings suite on a release build:

```sh
example/maestro/install.sh android <adb serial> --variant release
example/maestro/run.sh android <adb serial> settings
```

Android emulators need a system image without the Play Store, such as a Google APIs one.
[Test the oldest versions](../guides/android-system-webview.md#test-the-oldest-versions) says why. Start them with
`-gpu host`, or they may render in software.

```sh
sdkmanager 'system-images;android-37.1;google_apis_ps16k;arm64-v8a'
avdmanager create avd -n mrw-api37 -k 'system-images;android-37.1;google_apis_ps16k;arm64-v8a' -d pixel_9_pro
emulator -avd mrw-api37 -gpu host
```

The suites use `evaluate`, so they need Android System WebView 83 or later. These images have the oldest versions the
suites run on:

- Android API 29, WebView 91: the `android-29` Google APIs image
- Android WebView 133: the `android-36` Google APIs image
- iOS 17.0: the simulator runtime's dmg from Apple's developer downloads, installed with `xcrun simctl runtime add <dmg>`
