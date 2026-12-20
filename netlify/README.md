# Netlify backend

Use the repository root and main branch. Build: `bash netlify/build.sh`. Publish: `netlify/public`. Functions: `netlify/functions`. The build no longer downloads or executes a video extractor.

Set `PRIVATEPLAY_TOKEN` and `YOUTUBE_API_KEY` in the project's environment variables, including Functions scope. Mark as secret. Create the key in Google Cloud and restrict it to YouTube Data API v3. No Google account cookies are used. Deploy after changes. `PRIVATEPLAY_SPONSORBLOCK` is no longer used.

GET /health returns status and backend mode. GET /search?q=... requires the private bearer token and uses YouTube Data API v3. GET /stream is retained only for an upgrade notice. The iOS 1.1 app opens playback in the YouTube app or browser, rather than extracting media.
