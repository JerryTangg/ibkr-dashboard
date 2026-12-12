import SwiftUI
import UIKit

struct ScenePrivacyCover: UIViewRepresentable {
    let session: FomoWebSession

    func makeUIView(context: Context) -> SceneObserver { SceneObserver(session: session) }
    func updateUIView(_ uiView: SceneObserver, context: Context) {}

    @MainActor
    final class SceneObserver: UIView {
        private weak var session: FomoWebSession?
        private weak var observedScene: UIWindowScene?
        private let cover = UIView()

        init(session: FomoWebSession) {
            self.session = session
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            cover.backgroundColor = .systemBackground
            cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            cover.accessibilityElementsHidden = true
        }

        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            let center = NotificationCenter.default
            center.removeObserver(self)
            cover.removeFromSuperview()
            observedScene = nil
            guard let scene = window?.windowScene else { return }
            observedScene = scene
            center.addObserver(self, selector: #selector(didActivate(_:)), name: UIScene.didActivateNotification, object: scene)
            center.addObserver(self, selector: #selector(willDeactivate(_:)), name: UIScene.willDeactivateNotification, object: scene)
            center.addObserver(self, selector: #selector(didEnterBackground(_:)), name: UIScene.didEnterBackgroundNotification, object: scene)

            // didMoveToWindow can run while SwiftUI is updating its view hierarchy.
            Task { @MainActor [weak self, weak scene] in
                guard let self, let scene, self.observedScene === scene else { return }
                switch scene.activationState {
                case .foregroundActive: self.update(.active)
                case .background: self.update(.background)
                default: self.update(.inactive)
                }
            }
        }

        @objc private func didActivate(_ notification: Notification) { update(.active) }
        @objc private func willDeactivate(_ notification: Notification) { update(.inactive) }
        @objc private func didEnterBackground(_ notification: Notification) { update(.background) }

        private func update(_ phase: DeviceAccess.Phase) {
            if phase == .active {
                cover.removeFromSuperview()
            } else if let window, phase == .background || session?.device.access.canReveal == true {
                // Install the opaque cover synchronously, before UIKit takes the snapshot.
                UIView.performWithoutAnimation {
                    cover.frame = window.bounds
                    window.addSubview(cover)
                    window.bringSubviewToFront(cover)
                }
            }
            session?.updatePhase(phase)
        }
    }
}
