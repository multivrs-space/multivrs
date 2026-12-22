export type AuthErrorCode =
  | "invalid_token"
  | "token_expired"
  | "jwks_unavailable"
  | "invalid_grant"
  | "invalid_client"
  | "invalid_state"
  | "invalid_webhook"
  | "unauthorized"
  | "not_found"
  | "request_failed"
  | "config";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode | (string & {}),
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AuthError";
  }
}
