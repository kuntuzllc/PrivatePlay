# PrivatePlay — personal iPhone video player

Original SwiftUI + AVPlayer app with a small private Python resolver. It is **not** SmartTube, a converted APK, or a polished production release. iOS 17+. No Firebase, analytics SDK, Google login, Google cookies, or third-party iOS packages. It uses native AVPlayer, HTTPS and Keychain. Do not publish or stream material without applicable permission.

## What is implemented

- Search public videos through your own resolver; paste a YouTube watch/short URL or a direct HTTPS media URL.
- Native playback, pause/seek/fullscreen, Picture in Picture, background audio configured, and lock screen media controls.
- Local bookmarked search results, no cloud sync or sign-in.
- Optional sponsor-segment skipping. Off by default on both client and server.
- No app telemetry; the server suppresses request logging. The origin/CDN and optional SponsorBlock service may still log metadata.
- Strict default TLS validation; no ATS bypasses or custom roots. The access token is stored in device-only Keychain and sent only to the configured server. No redirect following for authenticated API requests.

## Important limitations

This is a first-version source project, NOT a signed or tested IPA. Linux validation covered the Python resolver logic only; iOS compilation, lock-screen playback, Picture in Picture, and end-to-end online playback still require real-device verification. This app does not intentionally inject ads, but cannot guarantee ad-free YouTube access or reliability. YouTube can change streaming protocols, restrict access, or block third-party clients. Check service terms and rights. It intentionally does not use Google account credentials, cookies, bypass restricted videos, or implement live/account features. The resolver returns direct progressive MP4 URLs; quality may be limited (commonly 360p/720p), signed URLs expire, and upstream headers or IP restrictions can prevent playback. If remote playback fails, retry on the same network as the resolver or use permitted direct media links. 4K, subscriptions, download, and synchronized history are not implemented.

SponsorBlock is optional and the only specifically integrated public segment-data service; enabling it discloses the video ID and server IP to SponsorBlock. Values are not sent when it is off. All searches and resolution requests are still sent to video providers by your backend, and AVPlayer fetches media directly from the provider. Local bookmarks store IDs/titles in app preferences. Direct links are only played when explicitly supplied by you.

## 1. Run your backend (Windows, Linux, or macOS)

Install Python 3.10+ and create a dedicated local virtual environment. Review yt-dlp and use its official PyPI package; update deliberately to a reviewed version as YouTube changes. Current yt-dlp may also require a supported JavaScript runtime for extraction; see https://github.com/yt-dlp/yt-dlp#dependencies . No Google login or cookie files should be added. The backend should run under an unprivileged local account.

Windows PowerShell:
```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:PRIVATEPLAY_TOKEN = & .\.venv\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(32))"
# Save token in your password manager for the iPhone Settings screen.
$env:PRIVATEPLAY_TOKEN
.\.venv\Scripts\python.exe server.py
```

macOS/Linux:
```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
export PRIVATEPLAY_TOKEN="$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')"
# Save the value in your password manager; reuse it for future restarts.
printf '%s\n' "$PRIVATEPLAY_TOKEN"
.venv/bin/python server.py
```

For optional sponsored segment skipping set PRIVATEPLAY_SPONSORBLOCK=1 before starting the server, then enable the switch in the app. Leave off for maximum privacy. Run unit tests with `python -m unittest -v test_server` from backend (no network needed). For a local check use an authenticated request to http://127.0.0.1:8787/search?q=music.

### Private network access from iPhone

The resolver binds ONLY to loopback and needs trusted HTTPS for iPhone access. One optional approach is Tailscale Serve: install Tailscale on server and phone, join the same tailnet, enable HTTPS certificates, and run on the server:

```
tailscale serve --bg 8787
```

Use the HTTPS URL printed by Tailscale Serve. Configure tailnet ACLs for your own device only; do not use Funnel or router port forwarding. Keep Tailscale, Python and yt-dlp updated. Tailscale is itself an external service; a private VPN plus your own properly trusted TLS reverse proxy is an alternative. The project does not include VPN software or trust certificates. The backend is intended for one person, not an internet-facing or multi-user hosting service. It is not audited or rate limited per user.

## 2. Build and install on your own iPhone (recommended)

If you have a Mac with modern Xcode, install Xcode from Apple and install XcodeGen using Homebrew:
```bash
brew install xcodegen
cd iOS
xcodegen generate
open PrivatePlay.xcodeproj
```
In Xcode Settings > Accounts, add your Apple Account. Select target PrivatePlay > Signing & Capabilities > Automatically manage signing > choose your Personal Team. If necessary change bundle ID to your own unique identifier. Connect and trust your iPhone, choose it as run destination and press Run. Enable Developer Mode only if Xcode requires it. Xcode installs your own build; no public IPA service or third-party signing website is needed. Personal-team signing may expire after seven days. For paid-team IPA export, use Product > Archive > Distribute App and an appropriate registered development or ad hoc export option.

## 3. Windows-only build option

Create your own private GitHub repository and upload this project's contents (including the hidden .github folder), but do NOT commit tokens, cookies or signing secrets. Actions > Build iPhone IPA (unsigned) > Run workflow. The included macOS workflow generates the Xcode project, builds a device application, then packages the unsigned IPA artifact if compilation succeeds. GitHub-hosted macOS Actions may consume your account's runner allowance. The artifact must be signed for your own device using an appropriate trusted signing method before installation. An unsigned IPA cannot be installed as-is. No Apple credentials are required or included in this workflow. Prefer Xcode direct install on a Mac for reduced exposure of Apple credentials.

## 4. Use

Open PrivatePlay > gear icon > enter private HTTPS URL and token. Tap Done; search a title or paste a YouTube link. Select a result, then use native player controls. For screen-off playback start an ordinary media item, then lock the phone and test pause/resume on the lock screen. If a video does not work, test a permitted direct HTTPS MP4 first.

## References / verification

- Apple background playback: https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playback
- Apple device signing: https://developer.apple.com/documentation/xcode/distributing-apps-to-your-development-devices
- yt-dlp: https://github.com/yt-dlp/yt-dlp
- Tailscale Serve: https://tailscale.com/docs/reference/tailscale-cli/serve
- SponsorBlock: https://github.com/ajayyy/SponsorBlock

## Netlify cloud backend

See [Netlify setup](netlify/README.md). The existing IPA uses the same API endpoints. Live video extraction and playback have not been verified on Netlify.
