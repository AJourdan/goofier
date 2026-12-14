// Signs Goofier releases, so the app only installs updates made with this key.
//
//   swift scripts/sign-update.swift create-key            once, ever
//   swift scripts/sign-update.swift public-key            goes in Updater.swift
//   swift scripts/sign-update.swift sign <zip> <version>  writes <zip>.sig
//
// The private key lives in the login Keychain as "Goofier update signing key"
// and is never printed or written to a file. Back it up from Keychain Access:
// without it, installed copies can't accept any more updates.
import CryptoKit
import Foundation
import Security

let service = "Goofier update signing key"
let account = "goofier"

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func loadKey() -> Curve25519.Signing.PrivateKey? {
    let query: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword, kSecAttrService: service,
        kSecAttrAccount: account, kSecReturnData: true,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data,
        let raw = Data(base64Encoded: data),
        let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw)
    else { fail("Couldn't read the signing key from the Keychain (status \(status)).") }
    return key
}

func requireKey() -> Curve25519.Signing.PrivateKey {
    loadKey() ?? { fail("No signing key in the Keychain. Restore it from your backup.") }()
}

let args = CommandLine.arguments
switch args.dropFirst().first {
case "create-key":
    // Replacing the key would cut off every installed copy, so never overwrite
    if loadKey() != nil { fail("A signing key already exists. Keeping it.") }
    let key = Curve25519.Signing.PrivateKey()
    let status = SecItemAdd(
        [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service,
            kSecAttrAccount: account, kSecAttrLabel: service,
            kSecValueData: key.rawRepresentation.base64EncodedData(),
        ] as [CFString: Any] as CFDictionary, nil)
    guard status == errSecSuccess else { fail("Couldn't save the key (status \(status)).") }
    print(key.publicKey.rawRepresentation.base64EncodedString())

case "public-key":
    print(requireKey().publicKey.rawRepresentation.base64EncodedString())

case "sign":
    guard args.count == 4 else { fail("usage: sign <zip> <version>") }
    guard let zip = try? Data(contentsOf: URL(fileURLWithPath: args[2])) else {
        fail("Can't read \(args[2])")
    }
    // Must match Updater.signedMessage. The version is signed too, so an old
    // release can't be passed off as a new one.
    let hash = SHA256.hash(data: zip).map { String(format: "%02x", $0) }.joined()
    let message = Data("goofier-update\n\(args[3])\n\(hash)".utf8)
    let signature = try requireKey().signature(for: message).base64EncodedString()
    try signature.write(toFile: args[2] + ".sig", atomically: true, encoding: .utf8)
    print("Wrote \(args[2]).sig")

default:
    fail("usage: create-key | public-key | sign <zip> <version>")
}
