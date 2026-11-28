import { toBase64 } from "@babillard/shared";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

/**
 * A secret this phone keeps while it waits for an emailed link, and the address it asked for.
 * The server only gets the secret's hash, and the link only signs in with the secret, so a link
 * someone else asked for can't sign this phone into their account.
 */
const VERIFIER_KEY = "babillard.signInVerifier";
const EMAIL_KEY = "babillard.signInEmail";

/** The hash to send with a sign-in request. Asking again reuses the secret, so every link it emails works. */
export async function startSignIn(email: string): Promise<string | undefined> {
  try {
    let verifier = await SecureStore.getItemAsync(VERIFIER_KEY);
    if (!verifier) {
      verifier = toBase64(Crypto.getRandomBytes(32));
      await SecureStore.setItemAsync(VERIFIER_KEY, verifier);
    }
    await SecureStore.setItemAsync(EMAIL_KEY, email);
    return (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier)).toLowerCase();
  } catch {
    // Without storage the link can't be checked here. The code still works.
    return undefined;
  }
}

/** The sign-in this phone started, if any. */
export async function pendingSignIn(): Promise<{ verifier: string; email: string | null } | null> {
  const verifier = await SecureStore.getItemAsync(VERIFIER_KEY).catch(() => null);
  if (!verifier) return null;
  return { verifier, email: await SecureStore.getItemAsync(EMAIL_KEY).catch(() => null) };
}

export async function finishSignIn(): Promise<void> {
  await Promise.all([SecureStore.deleteItemAsync(VERIFIER_KEY), SecureStore.deleteItemAsync(EMAIL_KEY)]).catch(() => undefined);
}
