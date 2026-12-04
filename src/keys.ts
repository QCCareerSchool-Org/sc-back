import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const privateKey = fs.readFileSync(path.join(__dirname, '../jwtRS256.key')).toString();
export const publicKey = fs.readFileSync(path.join(__dirname, '../jwtRS256.pub.key')).toString();

if (!process.env.JWT_SECRET_BASE64) {
  throw Error('Environment variable JWT_SECRET_BASE64 not found.');
}

/**
 * Shared secret for HS512-signed JWTs, read from the base64-encoded `JWT_SECRET` environment variable.
 * The RSA key pair above is still loaded so tokens issued before the switch to HS512 can be verified.
 */
export const jwtSecret = Buffer.from(process.env.JWT_SECRET_BASE64, 'base64');
