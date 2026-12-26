# Nimbus and the QubixHost Discord bot

The uploaded QubixHost bot already implements slash commands and an HTTP
client. Nimbus implements the supported portion of its bridge contract
under `/api/v1/discord`. Do not use an administrator API key or expose
the Discord bot token to browsers.

## Configure Discord OAuth2 and DM verification

1. Open the Discord Developer Portal and choose the application for the bot.
2. In Nimbus Admin → Settings → Discord two-factor authentication, keep
   the existing verified bot token.
3. Under Automatic Discord account linking, copy the displayed redirect
   URL. Add it exactly to the application's OAuth2 redirect URLs. It is
   derived from the panel's configured WEB_URL, normally
   `https://panel.qubixhost.cyou/account?discord_mfa=1`.
4. Copy the application's ID and OAuth2 client secret into Nimbus and save.
   The secret is encrypted server-side. Only the `identify` scope is requested.
5. In an authenticated account's Account Settings, click Connect Discord
   account, authorize Discord, and enter the DM code in Nimbus. A successful
   check rotates the session version and keeps the confirming browser signed
   in. Login prompts for the Discord code only if Discord MFA is enabled;
   email OTP remains registration-only.

## Connect the slash-command bot

Generate a random bridge secret using `openssl rand -hex 32`. In Nimbus Admin →
Settings → Discord hosting bot bridge, save that same secret. Nimbus encrypts
it at rest and never returns it from the status endpoint. The legacy
`PANEL_BRIDGE_TOKEN` environment variable remains a fallback when no Admin
Settings value is saved. Do not share the generated value or put it in Git.
In the bot's own protected environment configure:

```dotenv
DC_TOKEN=<existing Discord bot token>
PANEL_BRIDGE_URL=https://panel.qubixhost.cyou
PANEL_BRIDGE_PREFIX=/api/v1/discord
PANEL_BRIDGE_TOKEN=<same random bridge secret>
```

The original ZIP already accepts these settings; no bot code changes needed.
Run only with trusted bot code and keep secrets private. Nimbus Under Attack Mode accepts only explicitly supported Discord bridge routes
with a valid bridge token and Discord identity header. Browser verification,
link ownership, recent MFA, and rate limits remain enforced as applicable.
Separate Cloudflare edge challenges may still block the bot.

A customer must have Discord MFA enabled and a fresh 2FA-verified Nimbus
session. In Account Settings generate the bot link code and copy the
`/link code:...` command into Discord. The code lasts five minutes, is
single-use, and is bound to the very same Discord account that was enrolled.
The panel automatically shows linked status. The link is invalidated if
the account's authentication version changes. Unlinking the bot does not
remove Discord login MFA. Power and support actions require a link proven
within ten minutes, which can be refreshed after signing in again.

## Supported command map

- `/link`, `/account`, `/unlink`: link, display, or revoke the customer bot link.
- `/profile`, `/security`, `/2fa`: display account/link and recent MFA status only.
- `/servers`, `/controlpanel`: the linked customer's assigned services only. The `id` returned by `/servers` is the service name; Nimbus resolves it only inside that linked customer's own services. Service names must be unique within that customer account.
- `/power`: start, stop (confirmation required), restart through the same
  Nimbus service lifecycle checks. Kill and reinstall are unsupported.
- `/resources`, `/connect`, `/allocations`: sanitized live metrics and
  assigned addresses (no credentials or SFTP secrets).
- `/activity server_id:...`: sanitized per-server activity.
- `/support`: creates a support ticket for the linked customer with AI consent off.
- `/help`: bot-local command list.

All other bridge routes in the ZIP return not-found/unavailable until they
have a safe, feature-specific adapter. This includes console, files, uploads,
backup management, databases, billing/renewals, plugins, versions, transfers,
schedules, global activity, alerts, players, startup, usage and subdomain changes.
Never proxy arbitrary API routes using the panel owner account.

The bridge token is separate from the bot token, and requests resolve the
Discord identity to a customer role from the database. Ownership, subscription
state and server transition checks are applied by Nimbus. Bot commands never
receive administrative rights. The bot's own private replies complement, but
do not replace, server-side checks.
