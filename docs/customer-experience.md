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

Admin → Customer Experience → Intro loading screen. The default is the bundled four-second H.264/AAC MP4 (the supplied intro video, with both original encoded tracks preserved and fast-start metadata). Revision 3 selects the bundled video and its own audio; previous uploaded files and links remain available to reselect. An owner/admin can still upload or link a custom MP4, mute the video, use its own audio, or upload an MP3. Audio autoplay is attempted immediately, but browsers can block it; in this case the video starts muted and offers Enable sound. If both playback attempts are blocked, Play intro with sound is available. Only publish media you own or may share.

Each uploaded file may be up to 2 GiB (2,147,483,648 bytes) via sequential 16 MiB chunks. The browser begins fetching the public intro configuration before hydration and requests the configured video as soon as available; if configuration fails or times out after 800 ms, it uses the bundled MP4. The video plays directly through the native browser player, with no artificial minimum display time, and closes on completion. It plays at most 15 seconds with a hard timeout and Skip intro. The intro runs only on the first opening of the panel in a browser tab session, including direct entry to authenticated routes. Reloading and in-app navigation do not replay it. Reduced motion skips it. Low Bandwidth mode retains the silent lightweight vector fallback without requesting video. Slow connections, decoder limitations and browser autoplay preferences can still affect playback. External links may fail if the host blocks browser playback or range requests.

For an existing VPS install, run `sudo apt-get update && sudo apt-get install -y ffmpeg` before uploading. Fresh installations install ffmpeg. Ensure at least 128 MiB of free disk space beyond the incoming media and space for the current media. The systemd working directory is /opt/nimbus: files are kept under /opt/nimbus/.nimbus-intro, outside Git/build output. Stop the API during a coordinated backup/restore and include this directory alongside MongoDB; normal database-only backups do not include it. This local-disk storage supports the existing single API instance; use shared media storage and distributed upload locks before horizontal scaling. Interrupted uploads can be restarted; an API restart discards in-memory staging state and the next upload of that kind replaces the staged file.

Acceptance: upload a real MP4 then play the preview; upload MP3, switch modes, save, open the panel in a new independent tab, and confirm that reloading login and authenticated dashboard/service/admin pages does not replay the intro (also with Low Bandwidth enabled); check embedded audio starts when allowed and that Enable sound works when autoplay is blocked; confirm owner/admin-only operations, customer rejection, invalid type and oversized files, range response, upload interruption, default restore, and Under Attack Mode still protecting admin/upload endpoints.
