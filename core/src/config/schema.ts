/**
 * zod schema for env/config. Keys must match .env.example.
 *
 * Roadmap: R3.03 · Design: ARCHITECTURE.md §12
 * Status: scaffold stub. Implement per ROADMAP.md, then update ROADMAP.md.
 */

// Draft. zod is installed in R1.09; until then this file documents the shape.
export interface PennyConfig {
  network: 'stellar:testnet';
  rpcUrl: string;
  usdcSac: string;
  usdcIssuer: string;
  accountWasmHash: string;
  webauthnVerifier: string;
  ed25519Verifier: string;
  spendingLimitPolicy: string;
  siteBudgetPolicy?: string;
  relayerUrl: string;
  x402FacilitatorUrl: string;
  pwaOrigin: string;
  merchantsOrigin: string;
  extensionId?: string;
}

// TODO(R3.03): export const configSchema = z.object({...}) and parseConfig(env): PennyConfig
