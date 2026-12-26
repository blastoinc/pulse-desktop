# Blasto Pulse Desktop and blastoinc/pulse

The desktop loads the configured HTTPS workspace. The server and web bundle supply the features below. Desktop discovery recognizes advertised flags, ignores unknown fields and allows anonymous connections. A missing flag never becomes a claim of server support.

## Navigation

Use Cmd on macOS or Ctrl on Linux and Windows with the keys below. All seven entries are also available from File and the tray. Append the link suffix to `blasto-pulse://`.

| Workspace | Path | Keys | Link suffix |
| --- | --- | --- | --- |
| Dashboard | / | 1 | dashboard |
| New market research | /research/new | Shift+R | research/new |
| Opportunities | /opportunities | 2 | opportunities |
| Stress test | /stress-test | 3 | stress-test |
| Worksheets | /worksheets | 4 | worksheets |
| Shared projects | /shared | 5 | shared |
| Workspace settings | /settings | 6 | settings |

Use `opportunity/<id>` and `stress-test/<id>` for individual records. Cmd/Ctrl+, opens desktop preferences. Cmd/Ctrl+[ and ] move through history. Cmd/Ctrl+F searches the current page. Use Cmd/Ctrl+Alt+R for a fresh reload.

## In-app help

Blasto Pulse supplies the documentation frozen for its release and the Help Assistant powered by Blasto Core. The workspace can identify the desktop wrapper through `window.blastoDesktop.platform === 'desktop'`.

| Help menu | Shortcut | Deep link | Workspace hash |
| --- | --- | --- | --- |
| Documentation / Documentación | F1 | `blasto-pulse://help/docs` | `#help/docs` |
| Help Assistant / Asistente de ayuda | Cmd/Ctrl+Shift+H | `blasto-pulse://help/assistant` | `#help/assistant` |

On a loaded workspace, the main process sends the hash to the preload over `pulse:help`. The preload preserves the current path and query. On startup or reconnect, the workspace opens at its root with the requested hash. The web app should handle both the initial hash and subsequent hash changes.

## Feature coverage

| Web capability | Desktop integration |
| --- | --- |
| Market research, pain mining, willingness to pay, incumbent weaknesses, workflow bottlenecks and regulatory shifts | Launch the web composer directly, with native editing and spelling suggestions. |
| Offline research and clarifying prompts | Run the workspace's research mode and prompts. Initial connection requires a reachable server. Connection failures offer retry. |
| Pulse Score and opportunity ranking | Web ranking plus optional native score alerts that open the selected opportunity. |
| Devil's Advocate stress testing | Open the stress-test view or a specific test by ID. |
| Planning worksheets, worksheet downloads and Markdown export (`markdown_export`) | Native Save dialog with a sanitized filename, progress and completion notifications. Click a completed download to reveal it. |
| Project import | Standard file input and workspace submission to `/api/projects/import`. No filesystem bridge is required. |
| Project sharing | Workspace sharing controls, shared projects view and same-origin links. |
| One-click Blasto Vibe handoff | `openInVibe({id,title})` uses the native handler with HTTPS fallback. |
| Email notifications | Configure delivery in web settings. The server sends mail. |
| Setup, registration, login and password reset | Workspace forms use the web endpoints including `/api/auth/setup`, `/api/auth/register` and `/api/auth/login`. The web app manages bearer tokens. Chromium applies cookie lifetimes. |
| Live data | Same-host WebSockets and HTTPS event streams pass through the session. Use WSS on HTTPS pages. Chromium mixed-content checks and server CSP still apply. |

## Integration contract

All windows use `persist:blasto-pulse`. Persistent cookies and origin storage survive relaunch. Chromium cookie domain rules apply across workspaces in this shared profile. Older per-workspace profiles are left untouched. Users may need to sign in again.

Automatic language checks preferred system languages, then the app locale, then English. Workspace requests carry `Accept-Language` set to `en-US,en;q=0.9` or `es-ES,es;q=0.9`. On load and changes the preload sets the document language and publishes `blasto:locale-change` with the language code in `detail`. Subscribe with `window.blastoDesktop.onLocaleChanged(language => …)` to translate an already rendered view without losing drafts.

Appearance uses `theme_preference`: `system` (default, follows the OS), `light` (Concept 06 Iridescent Horizon) or `dark` (Concept 03 Dusk Atelier). Desktop caches the choice in `settings.json` and applies it before the window opens. Theme uses `onThemeChanged` and `blasto:theme-change` with `{source, dark, theme_preference}`. When the workspace is signed in, desktop reads and writes `/api/profile/theme` so the Core profile stays the source of truth. All subscriptions return an unsubscribe function.

## OAuth and SSO

1. Register `onAuthCallback` in the workspace main frame before calling `startOAuthFlow()`. The default returns a random state and a redirectUri on an ephemeral 127.0.0.1 port at `/auth/callback`. Passing `'protocol'` selects `blasto-pulse://auth/callback`.
2. Include the returned state and redirectUri in the provider authorization request. Open the provider's HTTPS URL in an external browser via a new window. Keep the initiating workspace document open. The web client owns PKCE, provider validation and code exchange.
3. Return a code or token with the matching state. The listener accepts one valid callback within five minutes. Navigation, replacement and quit cancel the flow. Unsolicited links, including cold starts, cannot log users in.
4. For a legacy provider that only sends `?token=…`, explicitly request `startOAuthFlow('token')`. This mode accepts a token without state. Validate the token and confirm the intended account before adopting it. Prefer a state-bound code flow.

## Shared Blasto Core sign-in

A workspace uses Blasto Core when `/api/auth/me` or `/api/auth/session` returns `sso_enabled: true` with `sso_login_url: "/api/auth/sso/login"`. Desktop reads the Core origin from the redirect of that URL and checks it against `/.well-known/openid-configuration`. The signed-out shell asks only for the self-hosted Blasto URL and starts Core sign-in in the system browser. **Sign in with QR code** creates an approve challenge at `POST /api/auth/qr/create` and polls `GET /api/auth/qr/status`. Saved accounts live in the shared Blasto account store so the other Blasto desktop apps can restore the same login. The signed-in account menu can link a mobile device with a link-mode QR code.

Every change to the store holds `shared-accounts.json.lock`, so two apps cannot overwrite each other. Pulse saves the new tokens after each renewal and uses newer ones from another app first. Core ties a refresh token to the app that received it, so each account also records its `clientId`.

- **Sign in with Blasto Core** in the File menu, the workspace's own sign-in link and `startOAuthFlow('core')` open Core in the system browser with Authorization Code and PKCE S256. Other Blasto apps share the Core session in that browser. `onAuthCallback` is not called. Desktop reloads the workspace when sign-in finishes.
- Core returns to `http://127.0.0.1:<port>/auth/callback`. `startOAuthFlow('core-protocol')` uses `blasto-pulse://auth/callback` instead.
- Desktop keeps the tokens in the main process, encrypted by the OS, and adds the access token as a Bearer header to workspace requests only. It renews the token when needed.
- **Sign out of all Blasto apps** ends the Core session at `end_session_endpoint` with `id_token_hint`. Signing out in the web app does the same. An account from a QR code has no ID token, so its session ends at `POST /revoke`. **Sign out of all accounts** ends every saved session the same way and warns when Core does not confirm one.
- The window may show only `/authorize`, `/api/auth/sso/*` and `/logout` on that exact Core origin.

Register a public client in Core with the ID `pulse-desktop`, the app `pulse` and the redirect URIs `http://127.0.0.1:*/auth/callback` and `blasto-pulse://auth/callback`. Without that client, sign-in opens inside the window and is not shared with other apps. To use another client or to fix the Core origin, set `ssoClientId` or `coreOrigin` in `settings.json` while the app is closed. Both return to their defaults when you connect to another workspace.

## Release verification

Check against the deployed web revision in GitHub Actions. Exercise the seven paths, save and reopen a project, import and export a worksheet, and verify a locale change with a draft open. Confirm the provider accepts each registered redirect and the workspace consumes the events above. Desktop unit tests alone cannot establish server behavior.
