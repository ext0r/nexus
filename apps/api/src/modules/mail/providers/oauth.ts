import { SignJWT, jwtVerify } from "jose";
import type { AppConfig } from "../../../config/env.js";
import type { GmailOAuthCredentials, MsGraphOAuthCredentials } from "./types.js";

const OAUTH_STATE_ISSUER = "nexus-api";
const OAUTH_STATE_AUDIENCE = "nexus-mail-oauth";

export type MailOAuthProvider = "gmail" | "outlook";

export interface OAuthExchangeResult {
  emailAddress: string;
  displayName: string;
  credentials: GmailOAuthCredentials | MsGraphOAuthCredentials;
}

export interface MailOAuthExchanger {
  exchangeGmailCode(
    config: AppConfig,
    code: string,
    fetchImpl?: typeof fetch
  ): Promise<OAuthExchangeResult>;
  exchangeOutlookCode(
    config: AppConfig,
    code: string,
    fetchImpl?: typeof fetch
  ): Promise<OAuthExchangeResult>;
}

export async function signOAuthState(
  userId: string,
  provider: MailOAuthProvider,
  secret: string
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ provider, purpose: "mail_oauth" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(OAUTH_STATE_ISSUER)
    .setAudience(OAUTH_STATE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(key);
}

export async function verifyOAuthState(
  stateToken: string,
  expectedProvider: MailOAuthProvider,
  secret: string
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(stateToken, key, {
    issuer: OAUTH_STATE_ISSUER,
    audience: OAUTH_STATE_AUDIENCE
  });

  if (
    typeof payload.sub !== "string" ||
    payload.purpose !== "mail_oauth" ||
    payload.provider !== expectedProvider
  ) {
    throw new Error("Invalid OAuth state token.");
  }
  return payload.sub;
}

function getCallbackUrl(config: AppConfig, provider: MailOAuthProvider): string {
  const base = config.API_PUBLIC_URL.replace(/\/+$/, "");
  return `${base}/api/v1/mail/accounts/oauth/${provider}/callback`;
}

export function buildGmailAuthUrl(config: AppConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.GMAIL_CLIENT_ID,
    redirect_uri: getCallbackUrl(config, "gmail"),
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/userinfo.email"
    ].join(" "),
    state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function buildOutlookAuthUrl(config: AppConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.MSGRAPH_CLIENT_ID,
    redirect_uri: getCallbackUrl(config, "outlook"),
    response_type: "code",
    response_mode: "query",
    scope: "offline_access Mail.ReadWrite Mail.Send User.Read",
    state
  });
  return `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params.toString()}`;
}

export const defaultMailOAuthExchanger: MailOAuthExchanger = {
  async exchangeGmailCode(
    config: AppConfig,
    code: string,
    fetchImpl: typeof fetch = fetch
  ): Promise<OAuthExchangeResult> {
    const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.GMAIL_CLIENT_ID,
        client_secret: config.GMAIL_CLIENT_SECRET,
        code,
        grant_type: "authorization_code",
        redirect_uri: getCallbackUrl(config, "gmail")
      })
    });
    if (!tokenRes.ok) {
      throw new Error(`Gmail token exchange failed with status ${tokenRes.status}`);
    }

    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    const profileRes = await fetchImpl(
      "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` }
      }
    );
    if (!profileRes.ok) {
      throw new Error(`Gmail profile fetch failed with status ${profileRes.status}`);
    }
    const profile = (await profileRes.json()) as { emailAddress: string };

    return {
      emailAddress: profile.emailAddress,
      displayName: profile.emailAddress,
      credentials: {
        provider: "gmail",
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token ?? "",
        expiresAtMs: Date.now() + (tokenJson.expires_in ?? 3600) * 1000
      }
    };
  },

  async exchangeOutlookCode(
    config: AppConfig,
    code: string,
    fetchImpl: typeof fetch = fetch
  ): Promise<OAuthExchangeResult> {
    const tokenRes = await fetchImpl(
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.MSGRAPH_CLIENT_ID,
          client_secret: config.MSGRAPH_CLIENT_SECRET,
          code,
          grant_type: "authorization_code",
          redirect_uri: getCallbackUrl(config, "outlook")
        })
      }
    );
    if (!tokenRes.ok) {
      throw new Error(`Microsoft token exchange failed with status ${tokenRes.status}`);
    }

    const tokenJson = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    const meRes = await fetchImpl("https://graph.microsoft.com/v1.0/me", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` }
    });
    if (!meRes.ok) {
      throw new Error(`Microsoft profile fetch failed with status ${meRes.status}`);
    }
    const me = (await meRes.json()) as {
      mail?: string;
      userPrincipalName?: string;
      displayName?: string;
    };
    const emailAddress = (me.mail ?? me.userPrincipalName ?? "").trim();

    return {
      emailAddress,
      displayName: me.displayName ?? emailAddress,
      credentials: {
        provider: "outlook",
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token ?? "",
        expiresAtMs: Date.now() + (tokenJson.expires_in ?? 3600) * 1000
      }
    };
  }
};
