/**
 * Validates a parsed request before decide() sees it: amount, payee, self-payment, asset by SAC ID,
 * network, and that origin/displayDomain come from the final URL.
 * Changing a rule here needs the user's OK (Constraints.md §3.1: asset matching, amount parsing).
 *
 * Roadmap: R3.07 · Req: PAY2 · Design: ARCHITECTURE.md §6.2 (E5, E6, E7, E9, E13)
 */
import { StrKey } from '@stellar/stellar-sdk';
import { TESTNET_USDC } from '../config/networks.js';
import { PennyError } from '../errors.js';
import { MAX_REQUEST_AMOUNT } from '../money/amount.js';
import type { Asset, PaymentRequest, WalletRecord } from '../types.js';
import { originParts } from './url.js';

export interface ValidateOptions {
  supportedAssets?: readonly Asset[];
}

export function validateRequest(
  req: PaymentRequest,
  wallet: WalletRecord,
  opts: ValidateOptions = {},
): PaymentRequest {
  const fail = (code: ConstructorParameters<typeof PennyError>[0], message: string): never => {
    throw new PennyError(code, message, { requestId: req.id });
  };
  const assets = opts.supportedAssets ?? [TESTNET_USDC];

  // E5: a positive integer of base units under the sanity ceiling.
  if (req.amount <= 0n) fail('INVALID_REQUEST', 'Amount must be greater than zero');
  if (req.amount > MAX_REQUEST_AMOUNT) fail('INVALID_REQUEST', 'Amount exceeds the sanity ceiling');

  // A payee must be a real account (G) or contract (C); muxed and malformed addresses are refused.
  if (!StrKey.isValidEd25519PublicKey(req.payTo) && !StrKey.isValidContract(req.payTo)) {
    fail('INVALID_REQUEST', 'Invalid payee address');
  }

  // E6: paying yourself would only burn fees and could hide a spoofed request.
  if (req.payTo === wallet.contractId) fail('SELF_PAYMENT', 'The payee is your own wallet');

  if (req.network !== wallet.network) fail('WRONG_NETWORK', `Request is for ${req.network}`);

  // D9: identity is the SAC contract ID; a matching code with another contract is a fake.
  const known = assets.find((a) => a.contract === req.asset.contract);
  if (!known)
    fail('UNSUPPORTED_ASSET', `Unsupported asset ${req.asset.code} (${req.asset.contract})`);

  // E9, E13: origin, resource and display name must be the final URL's, recomputed here, never trusted.
  const parts = originParts(req.resourceUrl);
  if (parts.origin !== req.origin || parts.displayDomain !== req.displayDomain) {
    fail('INVALID_REQUEST', 'Request origin does not match its final URL');
  }

  return { ...req, asset: known ?? req.asset, resourceUrl: parts.resourceUrl };
}
