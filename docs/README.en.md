# TabLilt

[Download ZIP · 174 MiB](https://github.com/fsy1sfas/TabLilt/releases/download/v1.0.1/TabLilt-1.0.1.zip) · [55-second demo](https://www.bilibili.com/video/BV1ef2VzAEZ2/) · [中文](../README.md) · [Testing](TESTING.md) · [Security](../SECURITY.md)

TabLilt is a voice-first side panel for desktop Edge and Chrome. Speak continuously, record one utterance, or type. The interface and command grammar are designed for Mandarin. The bundled recognizer also handles English words, including many site names.

The extension operates in the browser. Dictation runs locally in WebAssembly. Responses can be read aloud by an installed system voice. Common operations such as opening a bookmark, searching a site, switching tabs, scrolling and controlling playback can run without sending a model request. You can stop an operation with **Alt + Shift + X**.

<p align="center"><img src="media/start.png" alt="TabLilt side panel" width="310"> <img src="media/actions.png" alt="Three spoken browser commands" width="310"></p>

The demo feeds synthesized Mandarin through a virtual microphone. It shows a real Bilibili search and a custom video page opened from a test bookmark. The ten commands run locally. It does not show live subscription inference.

## Install

1. Download **TabLilt-1.0.1.zip** from [Releases](https://github.com/fsy1sfas/TabLilt/releases/latest) and extract it into a permanent folder. The automatically generated source archives require a build.
2. Open `edge://extensions/` or `chrome://extensions/`. Turn on Developer mode, choose **Load unpacked**, and select the extracted **TabLilt** folder containing `manifest.json`.
3. On the setup page, grant microphone and site permissions as needed. Try the microphone check before starting a call. Pin the extension to the toolbar.

The distributed build includes the speech assets. It requires no desktop companion, native-messaging bridge, local server or command line.

## Use an eligible ChatGPT plan

Select **Continue with ChatGPT** to sign in and authorize plan usage on OpenAI's site. TabLilt uses the [open-source sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source) and the [public Responses API](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). The model picker comes from the authorized account. A personal API key is not required. Account eligibility, available models, reasoning settings and usage limits can vary.

Temporary authorization stays in extension memory. You can opt into a local encrypted session file for reuse across restarts. Keep this file private and outside the unpacked extension. If it expires or the browser revokes access, reconnect through the settings page.

You can set request limits per instruction and call. Ambient sound can be mistaken for speech. The wake phrase, headset and review-before-send options can help. Silence alone does not initiate model inference. Check the [official usage dashboard](https://chatgpt.com/settings/usage) for actual usage.

## Page access

Ask about selected text, the current page, or a screenshot of the visible tab. Keep up to three page excerpts for comparison with a fourth. Page text, screenshot sharing and access to private hosts have separate settings. Enable preview to inspect attached content before sending. Screenshots are resized and common fields are masked, but masking cannot identify every sensitive item. Do not share confidential pages.

The extension limits actions to supported commands and identified controls. Some actions require confirmation. Browser-internal pages, verification challenges, protected sites, certain PDFs and custom video players may not work. See [test results](RESULTS.md) for the scope of validation, including the distinction between real browser actions and the simulated model service.

[Build from source](TESTING.md) · [MIT license](../LICENSE) · [Third-party components](../THIRD_PARTY.md)
