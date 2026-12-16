import UIKit

/// SwiftUI owns the window and link delivery in Capacitor 9. Only the shell's per-scene lifecycle stays here.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    func sceneDidBecomeActive(_ scene: UIScene) {
        PleiadShell.setForeground(true)
        PleiadBridgeViewController.active?.hostWindow?.enterForeground()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        PleiadShell.setForeground(false)
        PleiadBridgeViewController.active?.hostWindow?.enterBackground()
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        PleiadBridgeViewController.active?.hostWindow?.leave(forget: false)
    }
}
