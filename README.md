# PrivatePlay — iPhone search and authorized media player

Version 1.1 uses the official YouTube Data API v3 for public video discovery. Selecting a YouTube result opens the official YouTube experience (app or browser). The app does not modify the YouTube player, remove ads, skip sponsors, extract audio/video, or enable background playback for YouTube. Google account credentials and cookies are not required by the private backend. For playback of media you have permission to access, direct HTTPS media links can still use the native player and background audio.

## Set up

1. Create a Google Cloud project, enable YouTube Data API v3, and create an API key restricted to that API. Do not commit the key or paste it into the app.
2. In Netlify project environment variables set `PRIVATEPLAY_TOKEN` (random URL-safe secret of 32+ characters) and `YOUTUBE_API_KEY` (Google API key, secret; Functions scope). Deploy the default branch. `/health` reports availability, not key validity.
3. On your Mac use `git clone https://github.com/kuntuzllc/PrivatePlay.git` (or update your existing repository), then `cd PrivatePlay/iOS`, `xcodegen generate`, `open PrivatePlay.xcodeproj`. Select your Apple development signing team and run on your iPhone. XcodeGen is available through Homebrew.
4. In the app's Settings enter the trusted HTTPS server origin and private access token; search for a video. Results open the official YouTube app or browser.

The Google key remains server-side. Search calls count toward the Google project's quota. The backend preserves a minimal iOS-compatible results schema. No direct YouTube stream endpoint is provided; the old /stream route returns an upgrade notice. The legacy Python extractor is not used by Netlify or this iOS version.

## Tests
`node --test netlify/tests/privateplay.test.mjs` verifies auth, query validation, API request parameters, error handling and response mapping with test data. Live Google API credentials and iPhone playback require actual testing.
