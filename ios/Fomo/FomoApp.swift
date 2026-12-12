import SwiftUI
import UIKit
import WebKit

@main
@MainActor
struct FomoApp: App {
    var body: some Scene {
        WindowGroup { FomoRootView() }
    }
}

@MainActor
private struct FomoRootView: View {
    @StateObject private var session = FomoWebSession()

    private var revealContent: Bool { session.device.access.canReveal }

    var body: some View {
        ZStack {
            VStack(spacing: 0) {
                webContent
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                if revealContent, !session.isProvisional, session.problem == nil,
                   session.externalLink == nil, let selected = session.selectedTab {
                    FomoTabBar(selection: selected, onSelect: session.navigate)
                }
            }
            .allowsHitTesting(revealContent)
            .accessibilityHidden(!revealContent)

            if !revealContent {
                Color(uiColor: .systemBackground).ignoresSafeArea()
                if session.device.access.phase == .active {
                    DeviceUnlockView(device: session.device)
                }
            }
        }
        .background(ScenePrivacyCover(session: session))
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .tint(.fomoIndigo)
        .onChange(of: revealContent, initial: true) { _, revealed in
            if revealed { session.startIfNeeded() }
        }
        .confirmationDialog("在浏览器中打开站外链接？", isPresented: showingExternalLink, titleVisibility: .visible,
                            presenting: session.externalLink) { url in
            Button("打开浏览器") { session.openExternalLink(url) }
            Button("取消", role: .cancel) { session.discardExternalLink() }
        }
        .alert("无法打开站外链接", isPresented: showingExternalError) {
            Button("好", role: .cancel) { session.dismissExternalError() }
        }
    }

    private var webContent: some View {
        let hidePage = session.isProvisional || session.problem != nil
        return ZStack(alignment: .top) {
            WebSurface(webView: session.webView)
                .opacity(hidePage ? 0 : 1)
                .allowsHitTesting(!hidePage)
                .accessibilityHidden(hidePage)

            if let progress = session.progress {
                ProgressView(value: progress)
                    .progressViewStyle(.linear)
                    .accessibilityLabel("正在打开页面")
                    .allowsHitTesting(false)
            }

            if let problem = session.problem {
                ContentUnavailableView {
                    Label(problem.title, systemImage: problem.icon)
                } description: {
                    Text(problem.detail)
                } actions: {
                    Button(session.canReturnHome ? "重新加载页面" : "重新打开总览", action: session.retry)
                        .buttonStyle(.borderedProminent)
                    if session.canReturnHome {
                        Button("返回总览", action: session.returnHome)
                            .frame(minHeight: 44)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(uiColor: .systemBackground))
            } else if session.isProvisional {
                Text("正在打开页面…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityHidden(true)
            }
        }
    }

    private var showingExternalLink: Binding<Bool> {
        Binding(get: { revealContent && session.externalLink != nil }, set: { shown in
            if !shown { session.discardExternalLink() }
        })
    }

    private var showingExternalError: Binding<Bool> {
        Binding(get: { revealContent && session.externalOpenFailed }, set: { shown in
            if !shown { session.dismissExternalError() }
        })
    }
}

private struct WebSurface: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

@MainActor
private struct DeviceUnlockView: View {
    let device: DeviceUnlock

    var body: some View {
        ContentUnavailableView {
            Label("fomo 已锁定", systemImage: "lock.fill")
        } description: {
            Text(device.failure ?? "请验证设备身份以查看 fomo。")
        } actions: {
            Button(action: device.verify) {
                if device.access.isVerifying {
                    ProgressView()
                        .accessibilityLabel("正在验证设备")
                } else {
                    Text("解锁 fomo")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(device.access.isVerifying)
        }
    }
}
