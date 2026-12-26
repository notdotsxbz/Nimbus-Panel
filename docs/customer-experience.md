# Customer experience settings

Open **Admin → Customer Experience** (also linked from Settings).

- Terms: publish your own approved text; no legal terms are fabricated by Nimbus.
  The current SHA-256 text version is required by the server on subsequent normal
  login and registration (including Google). Existing sessions continue working.
  A fresh install without published terms can still sign in for setup. Acceptance
  is recorded in the audit log after identity verification. Terms are plain text.
- Useful links: add up to eight HTTPS destinations with labels and descriptions.
  Cards are visible on Dashboard and Useful Links. Visit opens the destination
  in a separate tab. Do not add untrusted links.
- Login artwork: only the owner can upload up to three PNG/JPEG/WebP images.
  Images are resized client-side and validated on the server. Use images you own
  or have permission to use. Login and registration use React Bits DriftWall
  (source licensed under the included MIT + Commons Clause notice) and respect
  reduced motion; mobile layouts are static.
- Profile: each account can upload/remove its banner and avatar independently.
  Password changes verify the current password and revoke Nimbus sessions;
  users sign back in afterwards. Email is shown read-only; email changes require
  a separate verified-email migration workflow.
- AI: connect an OpenRouter API key under Customer Experience. Key validation
  uses the OpenRouter key endpoint and the stored key is AES-GCM encrypted, never
  returned to browsers. All chat requests set `openrouter/free` and zero price
  ceilings with no paid fallback. Free availability/limits are managed by
  OpenRouter. Use a restricted key in production where possible. The assistant
  has no tools or ability to change services. Selected server data is limited
  to owned service type/status/resource limits/software and latest recorded
  metrics; it does not send server logs, account info, credentials or service
  identifiers. Customer-entered questions/history go to OpenRouter; users
  should not share secrets or personal data. AI answers are advisory, not
  guaranteed accurate. Chat history is kept in the open browser component only.

## Acceptance checks

1. Publish terms as an administrator. Sign out, verify the checkbox on login
   and final registration step, confirm old versions are rejected by the API.
2. Add a website/Discord link and check Visit opens the correct HTTPS address.
3. Upload login artwork as owner; test login and registration at laptop and
   mobile widths and with reduced motion enabled.
4. Upload a profile banner/avatar as two separate users; ensure each account
   only retrieves its own assets. Test a password change against a test account.
5. Connect a legitimate OpenRouter key; open Ask Nimbus from the bottom-right
   corner. Ask for a server recommendation and optionally select an owned server.
   Confirm the provider receives free-only requests, and exhausted quota gives a
   readable error without any paid fallback. Do not expose API credentials.
6. Repeat while Under Attack Mode is on; the existing origin verification
   gates the new endpoints and pages too.

Live OpenRouter and Firebase calls require deployment credentials. Local tests
mock upstream responses; no real key or production data is used.

## Intro loading screen

Admin → Customer Experience → Intro loading screen. The default is the four-second built-in crown ripple animation (inline SVG and CSS, no MP4 or autoplay dependency). On this release, previously selected legacy videos become inactive without deleting their uploaded media or URLs; an owner/admin can select them again, upload an MP4, or provide a direct public HTTPS MP4 link (no server-side fetching). The built-in intro automatically replaces a custom video that errors or fails to start within 3.5 seconds. Use muted playback, an uploaded MP3, or (for a custom MP4 only) the video's own sound. The browser starts muted and offers Enable sound; audible autoplay is not guaranteed. Only use media you own or are authorized to share. All published media is public to panel visitors. Do not paste signed/private URLs.

Each file may be up to 2 GiB (2,147,483,648 bytes). The browser sends sequential 16 MiB chunks through the existing API proxy; no 2 GiB HTTP request or in-memory buffer is used. Each kind has a single staged upload; the previous published media remains active until validation and publication succeed. The server uses ffprobe to check the media. Use H.264/AAC MP4 for widest compatibility and short clips: the intro plays at most 15 seconds, with a hard timeout and Skip intro. The intro runs only on the first opening of the panel in a browser tab session, including direct entry to authenticated routes. Reloading, ordinary in-app navigation and automatic status polling do not replay it. Opening a new independent tab starts a new session. Reduced motion skips the animation. Low Bandwidth mode uses the silent built-in vector animation without fetching custom video or audio. External links may fail if the host blocks browser playback or range requests.

For an existing VPS install, run `sudo apt-get update && sudo apt-get install -y ffmpeg` before uploading. Fresh installations install ffmpeg. Ensure at least 128 MiB of free disk space beyond the incoming media and space for the current media. The systemd working directory is /opt/nimbus: files are kept under /opt/nimbus/.nimbus-intro, outside Git/build output. Stop the API during a coordinated backup/restore and include this directory alongside MongoDB; normal database-only backups do not include it. This local-disk storage supports the existing single API instance; use shared media storage and distributed upload locks before horizontal scaling. Interrupted uploads can be restarted; an API restart discards in-memory staging state and the next upload of that kind replaces the staged file.

Acceptance: upload a real MP4 then play the preview; upload MP3, switch modes, save, open the panel in a new independent tab, and confirm that reloading login and authenticated dashboard/service/admin pages does not replay the intro (also with Low Bandwidth enabled); check sound only starts after consent; confirm owner/admin-only operations, customer rejection, invalid type and oversized files, range response, upload interruption, default restore, and Under Attack Mode still protecting admin/upload endpoints.
