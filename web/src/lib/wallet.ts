/** Browser-wallet helpers (EIP-1193, e.g. MetaMask). ethers is loaded lazily to keep the main bundle small. */

interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export const hasWallet = () => typeof window !== "undefined" && !!window.ethereum;

export class WalletError extends Error {}

/** Asks the wallet for an account and returns a signer bound to it. */
export async function connectWallet() {
  if (!window.ethereum) throw new WalletError("No browser wallet found. Install a wallet such as MetaMask to continue.");
  const { BrowserProvider } = await import("ethers");
  try {
    const provider = new BrowserProvider(window.ethereum);
    const signer = await provider.getSigner();
    return { address: await signer.getAddress(), sign: (message: string) => signer.signMessage(message) };
  } catch (e) {
    throw new WalletError(isRejection(e) ? "The request was cancelled in your wallet." : "Couldn't connect to your wallet.");
  }
}

/** Runs challenge → sign → submit. Signing is free and authorises no transaction. */
export async function signChallenge(
  getChallenge: (address: string) => Promise<{ nonce: string; message: string }>,
) {
  const wallet = await connectWallet();
  const { nonce, message } = await getChallenge(wallet.address);
  let signature: string;
  try {
    signature = await wallet.sign(message);
  } catch (e) {
    throw new WalletError(isRejection(e) ? "The signature request was cancelled." : "Your wallet couldn't sign the message.");
  }
  return { nonce, signature, address: wallet.address };
}

function isRejection(e: unknown): boolean {
  const err = e as { code?: unknown; info?: { error?: { code?: unknown } } };
  return err?.code === "ACTION_REJECTED" || err?.code === 4001 || err?.info?.error?.code === 4001;
}

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
