import { MongooseModule } from "@nestjs/mongoose";
import { User, UserSchema } from "../users/user.schema";
import { EmailOtp, EmailOtpChallenge, EmailOtpChallengeSchema } from "./email-otp";
import { DiscordMfa, DiscordChallenge, DiscordChallengeSchema } from "./discord-mfa";
import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { env } from "../../config/env";
import { AuditModule } from "../audit/audit.module";
import { UsersModule } from "../users/users.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { AuthController } from "./auth.controller";

@Module({
  imports: [
    UsersModule,
    MongooseModule.forFeature([{name:User.name,schema:UserSchema},{name:DiscordChallenge.name,schema:DiscordChallengeSchema},{name:EmailOtpChallenge.name,schema:EmailOtpChallengeSchema}]),
    IntegrationsModule,
    AuditModule,
    JwtModule.register({ global: true, secret: env.jwtSecret }),
  ],
  controllers: [AuthController],
  providers: [DiscordMfa,EmailOtp],
})
export class AuthModule {}
