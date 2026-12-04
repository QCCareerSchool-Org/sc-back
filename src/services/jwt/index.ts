export interface IJWTService {
  /** Signs the payload and resolves with the encoded token. */
  sign: (payload: string | Record<string, unknown> | Buffer) => Promise<string>;
  /**
   * Verifies the token's signature and resolves with its decoded payload.
   * Callers must validate the payload's shape before using it.
   */
  verify: (token: string) => Promise<unknown>;
}
