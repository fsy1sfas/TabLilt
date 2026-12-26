# Security boundaries

TabLilt runs inside the browser. The packaged extension has no shell bridge, native-messaging host, remote debugger, screen-sharing service, or remotely hosted executable code. Scripts and the WebAssembly runtime are bundled locally.

## Account access

The only cloud inference path is the [open-source Sign in with ChatGPT flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in). The extension creates a public client registration with a stable per-installation host ID. The sign-in tab, state, nonce, PKCE verifier and callback URI are bound to a single attempt.

An extension session rule handles only a top-level navigation in that sign-in tab, on the exact random loopback port and callback path for this attempt. It routes the result to a bundled page. No local TCP listener is started. This browser adaptation is maintained by TabLilt. An invalid, expired or mismatched return is rejected. The app validates the ID token using OpenAI's published keys and checks the requested plan scopes before inference. It cannot read the user's ChatGPT conversation history.

Credentials are held by the extension worker. Optional persistence uses an explicit File System Access handle and the browser's Web Crypto API. The credentials are sealed with AES-GCM, a fresh IV and registration-bound additional data. The key is non-extractable and specific to the selected local file. Access depends on the browser's permission and profile lifecycle. This does not protect against a compromised device, a malicious extension update, or a process that controls the browser profile.

## Browser control

- Page inspection runs on demand in the isolated world. Control IDs bind to a document, URL, element, role, label and action attributes. A replaced target or changed destination invalidates a pending action.
- The model receives bounded excerpts and a small action vocabulary. Its output is data. TabLilt does not evaluate model-provided JavaScript, CSS selectors, keyboard scripts, shell commands or arbitrary navigation instructions.
- A completed response is required before a model-proposed step can run. Cancellation, malformed calls, stale documents and mid-stream errors stop execution.
- The user retains control of account access, passwords, verification codes, payments and high-risk actions. Some effects, including draft replacement and submission, require a visible confirmation. These checks are heuristic. A page may label a button deceptively or perform side effects in its own scripts.
- Page content may contain misleading instructions. Use the assistant with sites you trust. Check the visible target and any preview before confirming. Keep sharing off for sensitive sessions.

## Reports

Please use the repository's private security reporting option if it is available. For a public issue, include only a minimal synthetic example, browser version and expected behavior. Do not attach session files, cookies, OAuth URLs, authentication responses, browser profiles or screenshots of private pages.
