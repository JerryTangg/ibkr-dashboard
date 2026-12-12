import LocalAuthentication
import Observation

@MainActor
@Observable
final class DeviceUnlock {
    private(set) var access = DeviceAccess()
    private(set) var failure: String?
    @ObservationIgnored private var context: LAContext?

    func updatePhase(_ phase: DeviceAccess.Phase) {
        access.updatePhase(phase)
        if phase == .background {
            context?.invalidate()
            context = nil
            failure = nil
        }
    }

    func verify() {
        guard let attempt = access.beginVerification() else { return }
        failure = nil
        let context = LAContext()
        let policy = LAPolicy.deviceOwnerAuthentication
        var error: NSError?
        guard context.canEvaluatePolicy(policy, error: &error) else {
            access.finishVerification(attempt, succeeded: false)
            failure = message(for: error)
            return
        }

        self.context = context
        context.evaluatePolicy(policy, localizedReason: "验证身份以查看 fomo。") { [weak self] success, error in
            Task { @MainActor in
                guard let self, self.access.finishVerification(attempt, succeeded: success) else { return }
                self.context = nil
                self.failure = success ? nil : self.message(for: error)
            }
        }
    }

    private func message(for error: Error?) -> String? {
        switch (error as? LAError)?.code {
        case .passcodeNotSet:
            "请先在 iPhone 设置中启用设备密码，然后重试。"
        case .userCancel, .systemCancel, .appCancel:
            nil
        default:
            "设备验证未完成，请重试。"
        }
    }
}
