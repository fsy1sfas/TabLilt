# Test TabLilt

The installable extension does not need a terminal, Python, Node.js or a server. This page is for contributors who want to build and verify the source.

## Build a development copy

Use Node.js 24.13 or later and a recent Playwright-compatible Chromium or Edge binary. The release uses the bilingual speech assets. The first build fetches the model revisions in [the asset lockfile](../scripts/assets.lock.json). Downloads stay in `.work/models` and are checked before packaging.

```sh
npm ci
npm run build
npm run check
npm test
```

Load the resulting `dist` directory as an unpacked extension. To rebuild without network access after the assets have been verified, use `npm run build -- --offline`. The optional `--lite` build uses a smaller Mandarin recognizer. It is less accurate on long passages and English names. It is intended for evaluation, not the recommended download.

## Browser tests

Set `BROWSER_PATH` to an installed Chrome for Testing, Playwright Chromium or compatible Edge executable. When Playwright Chromium is already installed at the default location the runner can discover it automatically.

```sh
npm run e2e
npm run pack
node tests/install.mjs
```

Use the release ZIP for the archive test. Its SHA-256 manifest and file list are produced by the same build. This is an integrity check, not a code-signing certificate.

The suite launches a new disposable browser profile. It does not connect to an existing browser session. Hostname resolution is disabled for public sites. The test provider has a local signing key generated in memory and implements a deliberately small synthetic response stream. The test copy grants permissions only in the isolated profile. No real subscription is needed, and there is no provider switch in the release. A separate fresh-install test loads the actual archive with optional permissions off.

The session tests exercise authentication state, rotating tokens, multiple accounts and protected file access. A temporary file handle stands in for the operating system's Save dialog. They do not certify that any given ChatGPT account is eligible or that a particular browser will remember file permissions.

## Microphone tests

Windows PowerShell can generate disposable 16 kHz speech samples using installed Mandarin system voices. The scripts write audio files, without playing them through the speakers. The browser uses a file-backed test microphone. No live mic input is used by this suite.

```powershell
./tests/synth.ps1 -Voices @(0,1) -Rates @(1,3,-1)
npm run test:voice
node tests/bench.mjs bilingual 360 smart
node tests/evaluate.mjs .work/reports/bench-bilingual-smart.json
```

For the synthetic voice benchmarks, duplicate WAV contents are removed before counting examples. Different Windows voice installations can produce different results. The offline benchmark processes samples faster than real time. Its delay estimate includes a simulated real-time queue. It does not measure network latency.

Playwright's service worker support does not expose every side-panel target as an ordinary page. The side-panel tests attach only to the TabLilt test target in the isolated test profile. The shipped extension has no debugger or native-messaging permission.

## Longer acceptance runs

These commands run in real time and are intentionally separate from the default suite. The arguments are seconds for voice runs and hours for the authorization lifetime check.

```sh
node tests/soak.mjs 7200
node tests/long-call.mjs 11220
node tests/session-age.mjs 3
```

The first test expects no transcript and no model request during two hours of silence. At the end, the browser must respond to a scroll command and hang up. The long-call test interleaves speech and silence with fan-like noise and short clicks. It checks that the active session can renew at normal hourly expiry boundaries. The session-age test leaves the extension UI closed and submits concurrent synthetic requests only after each hourly window.

## Test the exact distribution and warm starts

After extracting the release archive, point both release tests at the folder containing its manifest. Neither adds optional permissions or replaces the model provider. Keep the file list from the corresponding pack command in `out` for the idle test.

The first-call test uses the speech samples generated above. It checks bookmark and history prompts, sign-in guidance, single-site access, continued navigation, and hangup. Its Bilibili results page is an offline fixture. By default, the audio begins with 6.9 seconds of silence. Pass `--immediate` to leave only the leading audio retained by the speech fixture. Set `VOICE` to a generated voice and rate pair such as `1-3` to repeat with a different speaker or tempo.

The two re-entry runs compare reopening voice after the recognizer is released against retaining the recognizer with the panel open.

```sh
node tests/release-first-call.mjs /path/to/unpacked/TabLilt
node tests/release-first-call.mjs /path/to/unpacked/TabLilt --immediate
node tests/release-idle.mjs /path/to/unpacked/TabLilt 7200
node tests/reentry.mjs 30
node tests/reentry.mjs 10 --standby
```

Use different `REENTRY_NAME` labels if you want to keep each report. Both re-entry tests wait approximately three minutes between bursts. The standby test also verifies that disabling standby releases the worker.

## Reproduce the five-condition experiment

This optional test needs Python 3, NumPy, SciPy and two distinct Mandarin voices installed on Windows. Generate the audio before running it. Each condition takes about 12 to 16 minutes. The synthetic search site and book pages do not require internet access. Make sure the browser is not already under heavy load when comparing timings.

```powershell
python -m pip install numpy scipy
./tests/perf/generate.ps1
$env:PACE='smart'
foreach ($condition in @('clear','indoor','far','quiet','fast')) {
  node tests/perf/matrix.mjs $condition
}
```

The 40 scripted requests are repeated with two voices and three rates in each condition. The expected outcome is a local action or a call to the test provider. An expected provider call tests routing, not a real model's answer. The timing origin is the end of the original voiced signal. Device processing, scheduled audio delivery and browser actions affect the result. Website loading time after navigation and live GPT response time are not measured.

## Test artifacts

Reports, audio and temporary profiles are under `.work`. Compiled output goes into `dist`, and release archives into `out`. None of those folders belongs in a source commit. A real signed-in browser test is a separate, voluntary step. Never paste a cookie, OAuth redirect URL or login file into an issue.
