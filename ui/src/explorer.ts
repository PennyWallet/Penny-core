/**
 * Testnet explorer links (links only; Penny never calls the explorer).
 *
 * Roadmap: R5.05, R9.19
 */
export const explorerTx = (hash: string): string =>
  `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerAccount = (id: string): string =>
  `https://stellar.expert/explorer/testnet/contract/${id}`;
