import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { createStore } from "./store";

const keyName = "coach-jack-database-key";
const fileName = "coach-jack.db";

// Readable after the first unlock since a restart, so a tap on the lock screen
// can be saved. THIS_DEVICE_ONLY keeps the key out of backups and new phones.
const keychain = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

function databaseKey() {
  const saved = SecureStore.getItem(keyName, keychain);
  if (saved) return saved;
  const key = Array.from(Crypto.getRandomBytes(32), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  SecureStore.setItem(keyName, key, keychain);
  return key;
}

export function openStore() {
  const db = SQLite.openDatabaseSync(fileName);
  // Without SQLCipher in the build, PRAGMA key does nothing and reports no error.
  const cipher = db.getFirstSync<{ cipher_version: string }>(
    "PRAGMA cipher_version",
  )?.cipher_version;
  if (!cipher) throw new Error("This build has no database encryption.");
  db.execSync(`PRAGMA key = "x'${databaseKey()}'"`);
  const store = createStore(db);

  // Check the file itself. An unencrypted SQLite file starts with readable text.
  db.execSync("PRAGMA wal_checkpoint(TRUNCATE)");
  const file = new File(`file://${db.databasePath.replace(/^file:\/\//, "")}`);
  const handle = file.open();
  const header = String.fromCharCode(...handle.readBytesSync(15));
  handle.close();
  if (header === "SQLite format 3")
    throw new Error("The phone database isn't encrypted.");
  return { store, cipher };
}
