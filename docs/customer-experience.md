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
