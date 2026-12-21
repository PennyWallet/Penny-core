/**
 * Device-key signing through smart-account-kit (ARCHITECTURE.md §6.5). The digest is signed by the KeyStore
 * (non-extractable WebCrypto key, spike V6); the kit builds the auth payload. There is no passkey path.
 * Sign ONLY after approval and ONCE per request (CH6, CH7, D15): a second signing session for the same
 * request throws, so a retry can only resend the stored payload.
 *
 * Roadmap: R3.11 · Req: PAY6 · Design: ARCHITECTURE.md §6.5, Decision.md D10, D15
 */
import { StrKey } from '@stellar/stellar-sdk';
import {
  KNOWN_AUTH_DIGEST_SCHEMES,
  signAuthEntryWithSigners,
  type AuthDigestSigner,
} from 'smart-account-kit';
import { PennyError } from '../errors.js';
import type { KeyStore } from '../storage/types.js';

export interface DeviceSignerOptions {
  keyStore: KeyStore;
  deviceId: string;
  /** The device key's G-address, as registered on the `dev:<id>` rule. */
  publicKey: string;
  /** On-chain context rule ID of `dev:<id>`. */
  contextRuleId: number;
  ed25519Verifier: string;
  accountWasmHash: string;
  networkPassphrase: string;
}

/** One signing session: signs the auth entries of ONE payment request. */
export interface SigningSession {
  /**
   * Signs one auth entry (base64 XDR) and returns the signed entry (base64 XDR). Shaped for the x402
   * client's `authorizeEntry(entry, signer, validUntil)` hook; the stricter of `validUntil` and the
   * session's expiry wins.
   */
  authorizeEntry(entryXdr: string, validUntilLedger?: number): Promise<string>;
  readonly expiresAtLedger: number;
}

export interface DeviceSigner {
  /** Starts the only signing session this request will ever get. Throws if one was started before. */
  forRequest(requestId: string, expiresAtLedger: number): SigningSession;
  /** True once a request has been signed (or a session started). */
  hasSigned(requestId: string): boolean;
}

export function createDeviceSigner(opts: DeviceSignerOptions): DeviceSigner {
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[opts.accountWasmHash];
  if (scheme === undefined) {
    throw new PennyError('SIGNING_FAILED', 'Unknown smart-account WASM: no auth digest scheme');
  }
  if (!StrKey.isValidEd25519PublicKey(opts.publicKey)) {
    throw new PennyError('SIGNING_FAILED', 'Device public key is not a G-address');
  }
  const rawPublic = StrKey.decodeEd25519PublicKey(opts.publicKey);
  const digestSigner = {
    signer: { tag: 'External', values: [opts.ed25519Verifier, rawPublic] },
    signAuthDigest: async (digest: Uint8Array) => {
      // The kit wraps the returned bytes itself (toCompatBuffer), so a plain Uint8Array is enough.
      return opts.keyStore.sign(opts.deviceId, new Uint8Array(digest));
    },
  } as unknown as AuthDigestSigner;

  // Requests that have had a session. Survives only this process: the pipeline also persists the
  // signed payload on the receipt BEFORE sending, and never calls forRequest for a receipt that has one.
  const started = new Set<string>();

  return {
    hasSigned: (requestId) => started.has(requestId),

    forRequest(requestId, expiresAtLedger) {
      if (started.has(requestId)) {
        throw new PennyError(
          'SIGNING_FAILED',
          'This request was already signed; retries reuse it',
          {
            requestId,
          },
        );
      }
      started.add(requestId);
      return {
        expiresAtLedger,
        async authorizeEntry(entryXdr, validUntilLedger) {
          const expiration =
            validUntilLedger === undefined
              ? expiresAtLedger
              : Math.min(validUntilLedger, expiresAtLedger);
          try {
            return await signAuthEntryWithSigners(entryXdr, [digestSigner], {
              networkPassphrase: opts.networkPassphrase,
              authDigestScheme: scheme,
              contextRuleIds: [opts.contextRuleId],
              expiration,
            });
          } catch (e) {
            if (e instanceof PennyError) throw e;
            throw new PennyError('SIGNING_FAILED', 'The device key could not sign this payment', {
              requestId,
              cause: e,
            });
          }
        },
      };
    },
  };
}
