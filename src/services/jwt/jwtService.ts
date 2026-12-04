import jwt from 'jsonwebtoken';

import type { IJWTService } from './index.js';

/**
 * Issues and verifies JWTs.
 *
 * New tokens are signed with HS512. Verification accepts both HS512 and the
 * legacy RS256 tokens, so tokens issued before the switch stay valid until
 * they expire.
 */
export class JWTService implements IJWTService {
  private readonly jwtSecret: jwt.Secret;

  /**
   * @param privateKey PEM-encoded RSA private key (legacy RS256 signing)
   * @param publicKey PEM-encoded RSA public key, used to verify legacy RS256 tokens
   * @param secret shared secret used to sign and verify HS512 tokens
   */
  public constructor(privateKey: string, private readonly publicKey: string, private readonly secret: Buffer) {
    this.jwtSecret = {
      key: privateKey,
      passphrase: 'CoUrSe123',
    };
  }

  public async sign(payload: string | Record<string, unknown> | Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      jwt.sign(payload, this.secret, { algorithm: 'HS512' }, (err, token) => {
        if (err) {
          reject(err);
        } else if (typeof token === 'undefined') {
          reject(new Error('token is undefined'));
        } else {
          resolve(token);
        }
      });
    });
  }

  public async verify(token: string): Promise<string | jwt.JwtPayload | undefined> {
    return new Promise((resolve, reject) => {
      jwt.verify(token, this.getSecretOrPublicKey, { algorithms: [ 'RS256', 'HS512' ] }, (err, payload) => {
        if (err) {
          reject(err);
        } else {
          resolve(payload);
        }
      });
    });
  }

  /**
   * Picks the verification key from the token header's `alg`: the RSA public
   * key for RS256 or the shared secret for HS512. Any other algorithm is rejected.
   * Defined as an arrow function so `this` stays bound when jsonwebtoken calls it.
   */
  private readonly getSecretOrPublicKey = (header: jwt.JwtHeader, callback: jwt.SigningKeyCallback): void => {
    switch (header.alg) {
      case 'RS256':
        return callback(null, this.publicKey);
      case 'HS512':
        return callback(null, this.secret);
      default:
        return callback(Error('Unsupported algorithm'));
    }
  };
}
