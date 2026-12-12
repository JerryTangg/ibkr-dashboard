import Foundation

struct DeviceAccess: Equatable {
    enum Phase { case active, inactive, background }

    private enum Verification: Equatable {
        case locked, verifying(UUID), verified
    }

    private(set) var phase: Phase = .inactive
    private var verification: Verification = .locked

    var canReveal: Bool { phase == .active && verification == .verified }

    var isVerifying: Bool {
        if case .verifying = verification { return true }
        return false
    }

    mutating func updatePhase(_ phase: Phase) {
        self.phase = phase
        // A system authentication sheet can cause .inactive without leaving the app.
        if phase == .background { verification = .locked }
    }

    mutating func beginVerification() -> UUID? {
        guard phase == .active, verification == .locked else { return nil }
        let attempt = UUID()
        verification = .verifying(attempt)
        return attempt
    }

    @discardableResult
    mutating func finishVerification(_ attempt: UUID, succeeded: Bool) -> Bool {
        guard verification == .verifying(attempt) else { return false }
        verification = succeeded ? .verified : .locked
        return true
    }
}
