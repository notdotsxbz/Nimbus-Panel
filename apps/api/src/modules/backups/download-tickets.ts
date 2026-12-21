import { createHash, randomBytes } from "node:crypto";
import { UnauthorizedException, HttpException, HttpStatus } from "@nestjs/common";
import type { AuthUser } from "../../common/auth.decorators";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const lifetime = 60_000;
type Grant = { backupId: string; actor: AuthUser; expires: number };

/** In-memory, single-use download grants for this control-plane process. No session token is sent in the form or URL. */
export class BackupDownloadTickets {
  private readonly grants = new Map<string, Grant>();
  issue(backupId: string, actor: AuthUser, now = Date.now()) {
    if (!Number.isInteger(actor.sessionTokenVersion)) throw new UnauthorizedException("Session cannot issue download tickets");
    for (const [key, grant] of this.grants) if (grant.expires <= now) this.grants.delete(key);
    if (this.grants.size >= 5000 || [...this.grants.values()].filter(grant => grant.actor.id === actor.id).length >= 10) {
      throw new HttpException("Too many pending backup downloads; wait a minute and retry", HttpStatus.TOO_MANY_REQUESTS);
    }
    const ticket = randomBytes(32).toString("hex");
    this.grants.set(digest(ticket), { backupId, actor: { ...actor }, expires: now + lifetime });
    return ticket;
  }

  consume(backupId: string, ticket: unknown, now = Date.now()): AuthUser {
    if (typeof ticket !== "string" || !/^[a-f0-9]{64}$/.test(ticket)) throw new UnauthorizedException("Invalid or expired backup download ticket");
    const key = digest(ticket);
    const grant = this.grants.get(key);
    if (!grant || grant.backupId !== backupId || grant.expires <= now) throw new UnauthorizedException("Invalid or expired backup download ticket");
    // Delete before any awaited operation so concurrent requests cannot replay the ticket.
    this.grants.delete(key);
    return grant.actor;
  }
}
