import { randomBytes } from "node:crypto";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { describe, expect, it } from "vitest";
import { createKeyBackup, openKeyBackup, toBase64, type KeyBackup } from "../src/e2ee";

const keys = [randomBytes(32), randomBytes(32)].map((key) => new Uint8Array(key));
const random = (length: number) => new Uint8Array(randomBytes(length));
const PASSPHRASE = "a long enough passphrase";

/** A backup as the first version of the app wrote it: no settings in the file, and a cheaper scrypt. */
async function v1Backup(passphrase: string): Promise<string> {
  const [salt, nonce] = [randomBytes(16), randomBytes(24)];
  const key = await scryptAsync(new TextEncoder().encode(passphrase.normalize("NFKC")), salt, { N: 2 ** 15, r: 8, p: 1, dkLen: 32 });
  const plain = new TextEncoder().encode(JSON.stringify(keys.map(toBase64)));
  return JSON.stringify({ app: "babillard", v: 1, salt: toBase64(salt), nonce: toBase64(nonce), ciphertext: toBase64(xchacha20poly1305(key, nonce).encrypt(plain)) });
}

// scrypt is slow on purpose, so each test runs it as few times as it can.
describe("key backups", { timeout: 180_000 }, () => {
  let backup: KeyBackup;

  it("records stronger scrypt settings in new backups and opens them", async () => {
    backup = await createKeyBackup(keys, PASSPHRASE, random);
    expect(backup.v).toBe(2);
    expect(backup.kdf).toEqual({ name: "scrypt", N: 2 ** 17, r: 8, p: 1 });
    expect(await openKeyBackup(JSON.stringify(backup), PASSPHRASE)).toEqual(keys);
  });

  it("refuses settings it never writes, rather than spending a phone's memory on them", async () => {
    expect(await openKeyBackup(JSON.stringify({ ...backup, kdf: { ...backup.kdf, N: 2 ** 24 } }), PASSPHRASE)).toBeNull();
    expect(await openKeyBackup(JSON.stringify({ ...backup, kdf: undefined }), PASSPHRASE)).toBeNull();
  });

  it("still opens a version 1 backup, short passphrase and all", async () => {
    const old = await v1Backup("eight ch");
    expect(await openKeyBackup(old, "eight ch")).toEqual(keys);
    expect(await openKeyBackup(old, "the wrong passphrase")).toBeNull();
  });

  it("refuses a short passphrase for a new backup", async () => {
    await expect(createKeyBackup(keys, "elevenchars", random)).rejects.toThrow();
  });
});
