# Nimbus email verification with Resend

Nimbus supports optional email verification after existing sign-in. A user
must first authenticate through the existing Firebase or installer-owner flow.
If the user has configured Discord MFA, that factor remains mandatory instead.
This is not passwordless login; it does not create accounts or replace Firebase.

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

On the main Nimbus panel VPS:

```bash
sudoedit /opt/nimbus/.env
```

Add or replace these three values (do not duplicate entries):

```dotenv
RESEND_API_KEY=re_REPLACE_WITH_YOUR_KEY
RESEND_FROM_EMAIL=verify@auth.qubixhost.cyou
NIMBUS_EMAIL_OTP_ENABLED=false
```

Keep the existing file permissions restrictive. Use a sender on your actual
verified domain. Do not copy the example key literally.

```bash
sudo systemctl restart nimbus-api
sudo systemctl is-active nimbus-api
```

Sign in as an administrator, open **Customer Experience**, and click
**Send test email to my account** in the Resend section. Confirm both API
acceptance and actual inbox delivery (including spam/junk if needed). The test
does not send a login code and does not enable enforcement.

Once delivery works, edit the same environment file to set
`NIMBUS_EMAIL_OTP_ENABLED=true`, restart the API, and test in a private
browser window while retaining an existing administrator session and SSH access.
Users without Discord MFA receive a six-digit code at their stored email.
It expires in five minutes, has a one-minute resend cooldown and at most
five verification attempts. Challenges are stored as hashes and consumed once.
The feature applies to new sign-ins, not existing sessions.

## Recovery

If the mail provider is unavailable, email verification fails closed instead
of signing the user in without a code. An authorized VPS administrator can
disable this optional factor by setting `NIMBUS_EMAIL_OTP_ENABLED=false`
and restarting nimbus-api. This does not disable existing Discord MFA.
Investigate delivery and re-enable only after a successful test.

Never share a verification code or API key. Resend acceptance is not proof of
inbox delivery; use the provider's delivery logs if a message does not arrive.
