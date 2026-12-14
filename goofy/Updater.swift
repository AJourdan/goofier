import Cocoa
import CryptoKit
import OSLog

/// Checks this project's GitHub releases and installs new versions in place.
///
/// Builds aren't signed with an Apple certificate, so macOS can't vouch for who
/// made them. Each release is signed with a private key instead (see
/// scripts/sign-update.swift), and only updates matching this public key are
/// installed, even if the GitHub account or the download were tampered with.
@MainActor
final class Updater {
    nonisolated private static let publicKey = "HprVr1zeTP6T+rYmDjAJKF4JK1JbeiS3VnAxncV6MYc="
    nonisolated private static let feed = URL(
        string: "https://api.github.com/repos/AJourdan/goofier/releases/latest")!
    private static let downloadPage = URL(
        string: "https://github.com/AJourdan/goofier/releases/latest")!

    /// Public, because macOS hides log text in release builds otherwise.
    /// Read it with: log show --last 1d --predicate 'category == "Updater"'
    private let logger = Logger(subsystem: "com.ajourdan.Goofy", category: "Updater")
    private var timer: Timer?
    private var isBusy = false
    /// Offered since launch, so the daily check doesn't ask about it again
    private var offeredVersion: String?

    struct Update: Sendable {
        let version: String
        let zip: URL
        let signature: URL
    }

    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    /// Checks now, then once a day
    func start() {
        check(userInitiated: false)
        timer = Timer.scheduledTimer(withTimeInterval: 24 * 60 * 60, repeats: true) {
            [weak self] _ in
            // Scheduled on the main run loop, so it fires on the main thread
            MainActor.assumeIsolated { self?.check(userInitiated: false) }
        }
    }

    func check(userInitiated: Bool) {
        guard !isBusy else { return }
        isBusy = true
        Task {
            defer { isBusy = false }
            do {
                guard let update = try await Self.findUpdate() else {
                    logger.notice("Up to date")
                    if userInitiated {
                        show("No Update Available", "You're running the latest version of Goofier.")
                    }
                    return
                }
                guard userInitiated || offeredVersion != update.version else { return }
                offeredVersion = update.version
                logger.notice("Found \(update.version, privacy: .public)")
                guard askToInstall(update) else { return }
                await install(update)
            } catch {
                logger.notice("Check failed: \(error.localizedDescription, privacy: .public)")
                if userInitiated { show("Update Check Failed", error.localizedDescription) }
            }
        }
    }

    // MARK: - Finding

    nonisolated private static var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    nonisolated static func isNewer(_ version: String, than current: String) -> Bool {
        version.compare(current, options: .numeric) == .orderedDescending
    }

    nonisolated private static func findUpdate() async throws -> Update? {
        struct Release: Decodable {
            struct Asset: Decodable {
                let name: String
                let browser_download_url: URL
            }
            let tag_name: String
            let assets: [Asset]
        }
        let release = try JSONDecoder().decode(Release.self, from: try await fetch(feed))
        let version = release.tag_name
        guard isNewer(version, than: currentVersion) else { return nil }

        // Release files keep the app's original "Goofy-" name, which older
        // versions look for
        func asset(_ name: String) throws -> URL {
            guard let asset = release.assets.first(where: { $0.name == name }) else {
                throw Failure("Version \(version) is missing \(name).")
            }
            return asset.browser_download_url
        }
        return Update(
            version: version,
            zip: try asset("Goofy-\(version).zip"),
            signature: try asset("Goofy-\(version).zip.sig"))
    }

    nonisolated private static func fetch(_ url: URL) async throws -> Data {
        let request = URLRequest(
            url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        let (data, response) = try await URLSession.shared.data(for: request)
        if let http = response as? HTTPURLResponse, http.statusCode != 200 {
            throw Failure("GitHub answered with an error (\(http.statusCode)). Try again later.")
        }
        return data
    }

    // MARK: - Installing

    private func install(_ update: Update) async {
        let app = Bundle.main.bundleURL
        do {
            try await Self.downloadAndReplace(app, with: update)
        } catch {
            logger.notice("Install failed: \(error.localizedDescription, privacy: .public)")
            let alert = NSAlert()
            alert.messageText = "Couldn't Install the Update"
            alert.informativeText =
                "\(error.localizedDescription)\n\nYour current version hasn't changed. You can also download the update yourself."
            alert.alertStyle = .warning
            alert.addButton(withTitle: "Open Download Page")
            alert.addButton(withTitle: "Cancel")
            if alert.runModal() == .alertFirstButtonReturn {
                NSWorkspace.shared.open(Self.downloadPage)
            }
            return
        }
        logger.notice("Installed \(update.version, privacy: .public), reopening")
        reopen(app)
    }

    nonisolated private static func downloadAndReplace(_ app: URL, with update: Update) async throws
    {
        let files = FileManager.default
        // macOS runs an app opened straight from Downloads from a hidden,
        // read-only copy, which can't be updated
        guard !app.path.contains("/AppTranslocation/"),
            files.isWritableFile(atPath: app.deletingLastPathComponent().path)
        else { throw Failure("Move Goofier to your Applications folder first, then try again.") }

        let zip = try await fetch(update.zip)
        let signature = try await fetch(update.signature)
        guard isSigned(zip, version: update.version, signature: signature) else {
            throw Failure("The download isn't signed by Goofier's developer, so it wasn't installed.")
        }

        // On the same disk as the app, so the final swap is a single rename
        let folder = try files.url(
            for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true)
        defer { try? files.removeItem(at: folder) }
        let archive = folder.appendingPathComponent("update.zip")
        let unpacked = folder.appendingPathComponent("unpacked")
        try zip.write(to: archive)
        try run("/usr/bin/ditto", "-x", "-k", archive.path, unpacked.path)

        guard
            let new = try files.contentsOfDirectory(at: unpacked, includingPropertiesForKeys: nil)
                .first(where: { $0.pathExtension == "app" }),
            let bundle = Bundle(url: new),
            bundle.bundleIdentifier == Bundle.main.bundleIdentifier,
            bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
                == update.version
        else { throw Failure("The download doesn't contain Goofier \(update.version).") }
        try run("/usr/bin/codesign", "--verify", "--deep", "--strict", new.path)

        // Takes the old app's place and name, so there's only ever one copy
        _ = try files.replaceItemAt(app, withItemAt: new, options: .usingNewMetadataOnly)
    }

    /// Must match scripts/sign-update.swift
    nonisolated static func signedMessage(_ zip: Data, version: String) -> Data {
        let hash = SHA256.hash(data: zip).map { String(format: "%02x", $0) }.joined()
        return Data("goofier-update\n\(version)\n\(hash)".utf8)
    }

    nonisolated private static func isSigned(_ zip: Data, version: String, signature: Data) -> Bool {
        guard let raw = Data(base64Encoded: publicKey),
            let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw),
            let text = String(data: signature, encoding: .utf8),
            let signature = Data(
                base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines))
        else { return false }
        return key.isValidSignature(signature, for: signedMessage(zip, version: version))
    }

    nonisolated private static func run(_ tool: String, _ arguments: String...) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw Failure("The download is damaged. Try again later.")
        }
    }

    /// Opens the new version once this one has quit
    private func reopen(_ app: URL) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = [
            "-c", "while /bin/kill -0 \"$0\" 2>/dev/null; do /bin/sleep 0.2; done; /usr/bin/open \"$1\"",
            String(ProcessInfo.processInfo.processIdentifier), app.path,
        ]
        try? process.run()
        NSApp.terminate(nil)
    }

    // MARK: - Alerts

    private func askToInstall(_ update: Update) -> Bool {
        let alert = NSAlert()
        alert.messageText = "Goofier \(update.version) is available"
        alert.informativeText =
            "You have \(Self.currentVersion). Goofier will install the update, then close and reopen. If you're typing a message, send it first."
        alert.alertStyle = .informational
        alert.addButton(withTitle: "Update Now")
        alert.addButton(withTitle: "Later")
        NSApp.activate(ignoringOtherApps: true)
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func show(_ title: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .informational
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }
}
