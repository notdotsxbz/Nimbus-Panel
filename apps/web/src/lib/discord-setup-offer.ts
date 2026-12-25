/** Tab-local, one-time invitation after a successful authentication. This is
 * only UI state: Discord enrollment and mandatory MFA are enforced by the API. */
export type DiscordSetupStatus = { configured: boolean; enabled: boolean; oauthConfigured: boolean };

export function shouldOfferDiscordSetup(status: DiscordSetupStatus, mustChangePassword?: boolean) {
  return !mustChangePassword && status.configured === true && status.enabled === false;
}
