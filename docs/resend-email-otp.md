# Nimbus email verification with Resend

Nimbus supports optional email verification for new self-registrations only.
Existing users do not receive email OTP on normal login. Existing Discord
MFA remains mandatory. When enabled, a new registration is pending until
the code is verified; trying to log in before completion directs the user
back to registration. Existing accounts are not retroactively marked pending.

## Verify the sending domain

1. In the Resend dashboard, add a domain you own (for example,
   `auth.qubixhost.cyou`). Use a dedicated subdomain to separate login email
   from website/game DNS.
2. Follow the Resend domain page's DNS instructions. Add the exact DKIM,
   SPF and MX records it displays to Cloudflare's appropriate DNS zone.
   Do not modify existing Minecraft, website, or mail records unnecessarily.
3. Wait until Resend marks the sending domain verified.
4. Create a **Sending access** API key, restricted to the sending domain.
   Never expose the key to the browser, GitHub, screenshots, or support tickets.

Official instructions: https://resend.com/docs/guides/dns/cloudflare and
https://resend.com/docs/dashboard/api-keys/permissions.

## Configure and test before enabling

1. Sign in as an owner or administrator and open **Admin → Customer
   Experience → Resend · Email OTP**.
2. Enter your Resend sending API key and an address on the verified domain
   (for example, `verify@auth.qubixhost.cyou`), then **Save credentials**.
   The key is encrypted in the database and never returned to the browser.
3. Click **Send test email to my account**. Confirm the message arrives in
   your inbox, including spam/junk if needed. API acceptance alone does not
   prove delivery.
4. Turn **Nimbus email OTP** on and confirm. Changes take effect for new
   registrations without an API restart. Test in a private browser
   window while retaining an existing administrator session and SSH access.

New self-registrations receive a six-digit code at their stored email.
The verification dialog shows a green success animation after the backend
verifies the code, or red feedback if verification fails. The code expires
in five minutes, has a one-minute cooldown before a new challenge can be
issued, and permits at most five attempts. Challenges are hashed and
consumed once. Existing sessions are not interrupted.

Disable OTP before changing its credentials; test again and re-enable after
confirming delivery. Legacy environment settings (`RESEND_API_KEY`,
`RESEND_FROM_EMAIL`, `NIMBUS_EMAIL_OTP_ENABLED`) remain supported until you
save database settings, which then take precedence.

## Custom Resend template

1. Open Resend → Templates, create or open your OTP template, and add a
   string variable named `OTP` (or another name such as `CODE`).
   Insert it in the email body, e.g. `{{{OTP}}}`, and publish the template.
2. Copy its ID or alias. In Nimbus, disable registration OTP temporarily,
   paste the ID/alias and exact variable name in Customer Experience, and
   save credentials. The saved API key is retained when left blank.
3. Send a test email. The template preview receives the placeholder
   `000000` and is not a usable OTP. Verify the code appears in the email
   and re-enable registration OTP.
4. Register a test account to verify the real six-digit code. Leave the
   template ID blank to use the built-in email. Additional required
   template variables must have defaults in Resend.

See https://resend.com/blog/introducing-templates for template syntax.
Publishing a new revision under the same template ID does not require a
Nimbus code update; test the revised template before relying on it.

## Recovery

If the mail provider is unavailable, email verification fails closed.
Use an existing admin session to disable email OTP. If you are locked out,
an authorized VPS administrator can edit the existing environment file
(`sudoedit /opt/nimbus/.env`) and set:

```dotenv
NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE=true
```

Restart the API with `sudo systemctl restart nimbus-api`. This flag takes
precedence over saved settings, and does not disable Discord MFA. Disable OTP
in Customer Experience, investigate delivery, then remove the emergency flag
and restart the API before testing and re-enabling.

Never share a verification code or API key. Use Resend's delivery logs if a
message does not arrive.
