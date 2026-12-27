/**
 * createPenny(platform, config, chain) → { fetch, wallet, pairing, receipts }: the one object every
 * surface uses. Chain access is injected (ChainIo) because policy and rule reads go through the kit,
 * which each app sets up its own way; everything else is wired here.
 *
 * Roadmap: R3.17 · Design: ARCHITECTURE.md §6.1, §6.8
 */
import type { PennyConfig } from './config/schema.js';
import { DAY_MS } from './decide/context.js';
import { TESTNET_PASSPHRASE } from './config/networks.js';
import { PennyError } from './errors.js';
import {
  approveUrl,
  pairingCode,
  verifyPairing,
  type PairingCheck,
  type PairingRequest,
  type RuleReader,
} from './pairing/pairing.js';
import { sellerShare, type ApprovedSeller } from './pairing/sellers.js';
import { pennyFetch, type PennyFetchOptions } from './pipeline/fetch.js';
import type { Platform } from './platform.js';
import { createMppPaymentBuilder } from './protocols/mpp-payment.js';
import { createMppAdapter } from './protocols/mpp.js';
import type { WalletPayer } from './protocols/wallet-signer.js';
import { detectProtocol } from './protocols/registry.js';
import { validateRequest } from './protocols/validate.js';
import { createX402Adapter } from './protocols/x402.js';
import { createX402PaymentBuilder } from './protocols/x402-payment.js';
import { createPaymentQueue } from './queue/payment-queue.js';
import { recheckUnknown, reconcileOnStartup, type ChainOutcome } from './receipts/receipts.js';
import type { LedgerClock } from './signing/expiry.js';
import { createDeviceSigner, type DeviceSigner } from './signing/signer.js';
import type { Amount, Asset, DeviceKey, Receipt, Surface, WalletRecord } from './types.js';
import { activeDevice } from './wallet/devices.js';
import { describeAccess, type WalletAccess } from './wallet/recovery.js';
import { revokedOrSame } from './wallet/revocation.js';
import type { NamedRule } from './wallet/rpc-chain.js';
import {
  createWalletReader,
  type ChainReader,
  type WalletReader,
} from './wallet/wallet-service.js';

/** Everything Penny reads from the chain. Built by the app from RPC and the kit. */
export interface ChainIo {
  reader: ChainReader;
  rules: RuleReader;
  /** Every rule a wallet has now: its passkeys and devices, wherever they were added. */
  listRules(contractId: string): Promise<NamedRule[]>;
  clock: LedgerClock;
  /** What the chain says about an in-flight receipt (by tx hash, or by expiry). */
  lookup(receipt: Receipt): Promise<ChainOutcome>;
}

export interface Penny {
  /** The whole payment pipeline. GET only for the extension's page-load flow. */
  fetch(url: string, init: RequestInit | undefined, opts: PennyFetchOptions): Promise<Response>;
  wallet: WalletReader;
  /** Who a page asks to be paid, read from its price. Nothing is signed or paid. */
  sellerAt(url: string): Promise<ApprovedSeller>;
  pairing: {
    code(publicKey: string): Promise<string>;
    approveUrl(req: PairingRequest): string;
    /**
     * Checks the PWA's callback on-chain against this device's key, and the daily limit or the sellers it asked
     * for. Approved sellers share the daily limit equally (`sellerShare`).
     */
    verify(
      callback: unknown,
      publicKey: string,
      dailyLimit?: Amount,
      sellers?: readonly ApprovedSeller[],
    ): Promise<PairingCheck>;
  };
  /** Every key that can act on the wallet, read from the chain (R8.03). */
  access(): Promise<WalletAccess[]>;
  receipts: {
    list(opts?: { limit?: number; origin?: string }): Promise<Receipt[]>;
    /** Run once on startup (the extension worker can die mid-payment). */
    reconcile(): Promise<Receipt[]>;
    /** Looks up recent payments with an unknown result again; returns those now settled or failed. */
    recheck(): Promise<Receipt[]>;
    clearHistory(): Promise<void>;
  };
}

/** Reading who a page belongs to happens before there is a wallet. */
const NO_WALLET: WalletRecord = {
  contractId: '',
  network: 'stellar:testnet',
  label: '',
  createdAt: 0,
};

export function createPenny(platform: Platform, config: PennyConfig, chain: ChainIo): Penny {
  const usdc: Asset = {
    code: 'USDC',
    issuer: config.usdcIssuer,
    contract: config.usdcSac,
    decimals: 7,
  };
  const supportedAssets = [usdc];
  const wallet = createWalletReader({
    chain: chain.reader,
    store: platform.store,
    now: platform.now,
    logger: platform.logger,
  });
  const queue = createPaymentQueue();
  const adapterOptions = {
    network: config.network,
    supportedAssets,
    now: platform.now,
    newId: () => crypto.randomUUID(),
  };
  // x402 first: a site that offers both is paid with x402.
  const adapters = [createX402Adapter(adapterOptions), createMppAdapter(adapterOptions)];
  // One signer per device for the life of this instance, so its sign-once guard spans every fetch.
  const signers = new Map<string, DeviceSigner>();
  const signerFor = (device: DeviceKey): DeviceSigner => {
    let s = signers.get(device.id);
    if (s === undefined) {
      s = createDeviceSigner({
        keyStore: platform.keyStore,
        deviceId: device.id,
        publicKey: device.publicKey,
        contextRuleId: device.contextRuleId,
        ed25519Verifier: config.ed25519Verifier,
        accountWasmHash: config.accountWasmHash,
        networkPassphrase: TESTNET_PASSPHRASE,
      });
      signers.set(device.id, s);
    }
    return s;
  };
  const deviceFor = async (surface: Surface): Promise<DeviceKey> => {
    const device = await activeDevice(platform.store, surface);
    if (device === undefined) {
      throw new PennyError('DEVICE_REVOKED', `This ${surface} is not paired with a wallet`);
    }
    return device;
  };

  return {
    wallet,

    async fetch(url, init, opts) {
      const record = await platform.store.wallet.get();
      if (record === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
      const device = await deviceFor(opts.surface);
      const payer: WalletPayer = {
        walletContractId: record.contractId,
        rpcUrl: config.rpcUrl,
        horizonUrl: config.horizonUrl,
      };
      try {
        return await pennyFetch(
          {
            fetch: platform.fetch,
            adapters,
            builders: {
              x402: createX402PaymentBuilder(payer),
              mpp: createMppPaymentBuilder({ ...payer, now: platform.now }),
            },
            wallet: record,
            walletReader: wallet,
            device: () => Promise.resolve(device),
            queue,
            store: platform.store,
            signer: signerFor(device),
            clock: chain.clock,
            context: { network: config.network, supportedAssets },
            now: platform.now,
            ...(platform.exclusive === undefined ? {} : { exclusive: platform.exclusive }),
            logger: platform.logger,
          },
          url,
          init,
          opts,
        );
      } catch (e) {
        const out = await revokedOrSame(e, {
          contractId: record.contractId,
          device,
          rules: chain.rules,
          devices: platform.store.devices,
        });
        if (out !== e) signers.delete(device.id);
        throw out;
      }
    },

    async sellerAt(url) {
      const res = await platform.fetch(url, { redirect: 'follow' });
      if (res.status !== 402)
        throw new PennyError('INVALID_REQUEST', `${url} doesn't ask for a payment`);
      const at = res.url === '' ? url : res.url;
      const req = await detectProtocol(res, adapters).parse(res, at);
      // The same checks as for a payment: a real address, priced in USDC on testnet.
      const { payTo } = validateRequest(req, NO_WALLET, { supportedAssets });
      return { address: payTo, name: new URL(at).host };
    },
    pairing: {
      code: pairingCode,
      approveUrl: (req) => approveUrl(config.pwaOrigin, req),
      async verify(callback, publicKey, dailyLimit, sellers) {
        if (
          sellers !== undefined &&
          (dailyLimit === undefined || config.siteBudgetPolicy === undefined)
        )
          throw new PennyError('INVALID_REQUEST', 'Approved sellers are not set up here');
        return verifyPairing(
          callback,
          {
            publicKey,
            ed25519Verifier: config.ed25519Verifier,
            usdcContract: config.usdcSac,
            spendingLimitPolicy: config.spendingLimitPolicy,
            dailyLimit,
            ...(sellers === undefined ||
            dailyLimit === undefined ||
            config.siteBudgetPolicy === undefined
              ? {}
              : {
                  approved: {
                    policy: config.siteBudgetPolicy,
                    list: { sellers, budget: sellerShare(dailyLimit, sellers.length) },
                  },
                }),
          },
          chain.rules,
        );
      },
    },

    async access() {
      const record = await platform.store.wallet.get();
      if (record === undefined) throw new PennyError('INVALID_REQUEST', 'No wallet set up yet');
      return (await chain.listRules(record.contractId)).map((r) =>
        describeAccess(r, config.webauthnVerifier),
      );
    },

    receipts: {
      list: (opts) => platform.store.receipts.list(opts),
      // The last day's payments stay: each site's daily budget is counted from them.
      clearHistory: () => platform.store.receipts.clearHistory(platform.now() - DAY_MS),
      reconcile: () =>
        reconcileOnStartup({
          receipts: platform.store.receipts,
          lookup: chain.lookup,
          now: platform.now,
        }),
      recheck: () =>
        recheckUnknown({
          receipts: platform.store.receipts,
          lookup: chain.lookup,
          now: platform.now,
        }),
    },
  };
}
