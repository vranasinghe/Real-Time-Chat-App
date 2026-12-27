# End-to-end encrypted messages: design

Date: 2026-12-28. The owner chose the recovery code and asked for it to be built on 2026-12-28.

## Intent

Only the two people in a chat can read it. The server, the database and anyone who copies them see locked text.

## Decided by the owner

- Every message is encrypted end to end.
- Old messages come back on a new device with a **recovery code**.

## Goals

- Chat text, chat photos and the notes sent with a like are locked on the sender's device.
- The server never receives a private key, a recovery code or the text of an encrypted message, except one message a member chooses to report.
- Encryption never falls back to plain text silently.

## Non-goals (first version)

- Forward secrecy (Signal's ratchet). A stolen private key opens that member's old messages.
- Hiding who talks to whom, when, message sizes, or whether a message is a photo.
- Private photo albums, profile photos and statuses. They are not messages.
- Encrypting messages sent before this feature. They stay as they are and are labelled "Not encrypted".
- The offline demo, which never uses the server.

## Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| Signal protocol, one key per device | Forward secrecy, but no practical web + React Native library here, and history needs its own backup | Not now |
| One key pair per member, only on the device | Simplest, but a new phone or browser loses all history | Not chosen |
| **One key pair per member, backup locked with a recovery code** | History survives a new device; no forward secrecy | **Chosen by the owner** |

## How a message is locked

Code: `mobile/lib/e2ee/core.ts`. Primitives come from the audited `@noble` libraries.

1. Each member has an X25519 key pair.
2. Conversation key = HKDF-SHA256(X25519(my private key, their public key), both public keys).
3. Message key = HKDF-SHA256(conversation key, 32 random bytes). Every message has its own.
4. The message key is expanded to a ChaCha20-Poly1305 key and nonce, and a 32-byte commitment.
5. The match, sender, kind and client id are authenticated with the text, so the server cannot move a message to another chat or change its sender.

Envelope, as unpadded base64url: `version (1) | sender public key (32) | recipient public key (32) | random (32) | commitment (32) | ciphertext and tag`.

The two public keys are in the envelope so old messages still open after a member gets a new key. A reader accepts an envelope only when the other key is one it already trusts for that person.

**Photos** are encrypted with their own random key. The message holds the photo id, that key and the image type.

**Notes** are locked for the recipient before a match exists, bound to the two member ids instead of a match.

## Keys, backup and recovery

- The key pair is created on the device the first time an eligible member opens the updated app, so others can write to them at once.
- Recovery code: 120 random bits, shown as six groups of four characters. The private keys are encrypted with it and stored on the server. The code has too many possibilities to guess, so no slow password hash is needed.
- A banner asks the member to save the code until they confirm it. A device that can read messages can show the code again.
- On a new device: enter the code, or choose **I lost my code**, which creates a new key. Old messages then stay unreadable on that device.
- Native keeps private keys in secure storage. Web has none, so they are in `localStorage` and are removed on sign-out. A live demo keeps them in its tab and replaces a missing key by itself.
- The app stores locked messages on the device, never the decrypted text.

## Trust

- A device remembers the public keys it has seen for each person. If a new one appears, the chat stops until the member accepts it.
- Both people can compare a 60-digit **safety number** and mark it verified. That is the only protection against a server that hands out a false key at first contact.

## Server rules

- `encryption_keys` holds every public key a member has had; the newest is current. `encryption_backups` holds the locked backup.
- A plain-text message or note is refused with `encryption_required` once either person has a key. Before that, older app versions keep working.
- An envelope must name both people's current public keys; otherwise 409 `key_changed`, and the app refreshes.
- Encrypted chat photos cannot be checked for a real image type on the server. The recipient's app only shows JPEG, PNG, WebP and GIF.

## Reports

The app sends the key of the one reported message. The server checks it against the stored commitment, so a reporter cannot invent text, then saves the opened message as evidence. If the key is missing or wrong the report is still saved, marked as not opened.

## This would be a failure even if it works

- Members lose their history because they never saw the recovery code.
- A changed key goes unnoticed.
- The app says "encrypted" for a message that was not.

## Known limits

- The web app's code comes from the server on every visit, so a compromised server could send code that steals keys.
- The server could delay, reorder or drop messages. It cannot change them, but their order and time are not protected.
- Performance and secure storage must be checked on real phones.
- A security specialist should review this before it is advertised.
