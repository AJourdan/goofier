//
//  AppDelegate.swift
//  goofy
//
//  Created by Daniel Büchele on 02/01/2026.
//

import Cocoa

@main
class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {

    private let updater = Updater()

    /// The Messenger window. Closing it only hides it, so notifications and
    /// the badge keep working; everything below makes sure it comes back.
    private weak var mainWindow: NSWindow?
    private var hideAfterExitingFullScreen = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Set window delegate to intercept close events
        if let window = NSApplication.shared.windows.first {
            window.delegate = self
            window.setFrameAutosaveName("MainWindow")
            mainWindow = window
            moveOnScreenIfNeeded(window)
        }

        addShowWindowMenuItem()

        updater.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // Keep running in dock when window closed
        return false
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // Hide window instead of closing when close button or CMD+W is pressed.
        // In full screen, leave full screen first: hiding it there leaves an
        // empty full-screen space behind and the window can get stuck in it.
        if sender.styleMask.contains(.fullScreen) {
            hideAfterExitingFullScreen = true
            sender.toggleFullScreen(nil)
        } else {
            sender.orderOut(nil)
        }
        return false
    }

    func windowWillEnterFullScreen(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        window.toolbar = nil
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        let toolbar = NSToolbar(identifier: "MainToolbar")
        window.toolbar = toolbar
        window.toolbarStyle = .unified

        if hideAfterExitingFullScreen {
            hideAfterExitingFullScreen = false
            window.orderOut(nil)
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool)
        -> Bool
    {
        // Dock icon clicked, or Goofy opened again from Finder or Spotlight.
        // `flag` is unreliable after a windowShouldClose -> orderOut cycle,
        // so decide from the window itself.
        showMainWindow()
        return true
    }

    /// Switching to Goofy with ⌘Tab (or Mission Control, or a script) makes
    /// it the active app without a "reopen", which used to leave it running
    /// with no window. Bring the window back whenever that happens.
    func applicationDidBecomeActive(_ notification: Notification) {
        guard let window = mainWindow, !window.isVisible || window.isMiniaturized else { return }
        // Leave it hidden while another Goofy window is up (e.g. Facebook login)
        let otherWindowShowing = NSApp.windows.contains {
            $0 !== window && $0.isVisible && $0.level == .normal && $0.canBecomeKey
        }
        guard !otherWindowShowing else { return }
        showMainWindow()
    }

    @objc func showMainWindow(_ sender: Any? = nil) {
        guard let window = mainWindow else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        moveOnScreenIfNeeded(window)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    /// The window's last position is restored at launch. If that was on a
    /// display that's no longer connected, the window would open off-screen
    /// and look like it never appeared. Center it on the main screen instead.
    private func moveOnScreenIfNeeded(_ window: NSWindow) {
        let frame = window.frame
        let visibleEnough = NSScreen.screens.contains { screen in
            let overlap = screen.visibleFrame.intersection(frame)
            return overlap.width >= 200 && overlap.height >= 100
        }
        guard !visibleEnough, let screen = NSScreen.main ?? NSScreen.screens.first else { return }

        let area = screen.visibleFrame
        let size = NSSize(
            width: min(frame.width, area.width), height: min(frame.height, area.height))
        window.setFrame(
            NSRect(
                x: area.midX - size.width / 2, y: area.midY - size.height / 2,
                width: size.width, height: size.height),
            display: false)
    }

    /// Window → Show Goofier (⌘1): a sure way back to the window. (⌘0 is View → Actual Size.)
    private func addShowWindowMenuItem() {
        guard let windowMenu = NSApp.windowsMenu
            ?? NSApp.mainMenu?.items.first(where: { $0.title == "Window" })?.submenu
        else { return }
        let item = NSMenuItem(
            title: "Show Goofier", action: #selector(showMainWindow(_:)), keyEquivalent: "1")
        item.target = self
        windowMenu.insertItem(item, at: 0)
        windowMenu.insertItem(.separator(), at: 1)
    }

    @IBAction func openGitHub(_ sender: Any?) {
        if let url = URL(string: "https://github.com/AJourdan/goofier") {
            NSWorkspace.shared.open(url)
        }
    }

    @IBAction func checkForUpdates(_ sender: Any?) {
        updater.check(userInitiated: true)
    }

}
