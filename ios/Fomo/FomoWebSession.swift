import Combine
import UIKit
import WebKit

extension PageProblem {
    var title: String {
        switch self {
        case .offline: "网络不可用"
        case .disconnected: "网络连接中断"
        case .timeout: "页面加载超时"
        case .serviceUnavailable: "服务暂时不可用"
        case .loadFailed: "页面加载失败"
        case .blockedNavigation: "已拦截此跳转"
        case .unsupportedContent: "无法显示此内容"
        case .processExited: "页面已停止运行"
        }
    }

    var detail: String {
        switch self {
        case .offline, .disconnected: "请检查 Wi-Fi 或蜂窝网络，连接恢复后再试。"
        case .timeout: "页面未能及时响应，请检查网络后重试。"
        case .serviceUnavailable: "请稍后重试，重新读取账户数据。"
        case .loadFailed: "暂时无法打开页面，请稍后再试。"
        case .blockedNavigation: "当前跳转或登录回跳不受支持，请返回总览。"
        case .unsupportedContent: "请返回总览，选择其他页面。"
        case .processExited: "请重新加载页面。未提交的操作可能需要重新填写。"
        }
    }

    var icon: String {
        switch self {
        case .offline, .disconnected: "wifi.slash"
        case .timeout: "clock"
        default: "exclamationmark.circle"
        }
    }
}

@MainActor
final class FomoWebSession: NSObject, ObservableObject, WKNavigationDelegate {
    let device = DeviceUnlock()
    let webView: WKWebView

    @Published private(set) var selectedTab: FomoTab?
    @Published private(set) var progress: Double?
    @Published private var isProvisional = false
    @Published private var preparingText = false
    var openingPage: Bool { isProvisional || preparingText }
    @Published private(set) var problem: PageProblem?
    @Published private(set) var externalLink: URL?
    @Published private(set) var externalOpenFailed = false

    private var progressObservation: NSKeyValueObservation?
    private var locationObservation: NSKeyValueObservation?
    private var recovery = PageRecovery()
    private var documentText = DocumentText()
    var canReturnHome: Bool { recovery.page != FomoNavigation.home }
    private var navigation: WKNavigation?
    private var started = false
    private var siteDocument = false
    private var loginInProgress = false

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent = [
            configuration.applicationNameForUserAgent, FomoNavigation.userAgentSuffix,
        ].compactMap { $0 }.joined(separator: " ")
        let bridge = ScriptMessageReceiver()
        NavigationBridge.install(on: configuration.userContentController, handler: bridge)
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()

        bridge.session = self
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = false
        webView.scrollView.keyboardDismissMode = .interactive
        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.refreshProgress() }
        }
        // pushState / replaceState changes do not start a new WKNavigation.
        locationObservation = webView.observe(\.url, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in
                guard let self, self.siteDocument, !self.isProvisional, !self.loginInProgress,
                      self.problem == nil else { return }
                self.recovery.locationChanged(self.webView.url)
                self.applyTextSize()
            }
        }
    }

    func updatePhase(_ phase: DeviceAccess.Phase) {
        device.updatePhase(phase)
        if !device.access.canReveal { discardExternalLink() }
    }

    func startIfNeeded() {
        if !started { retry() } else { applyTextSize(beforeReveal: true) }
    }

    func updateTextSize(_ size: FomoTextSize) {
        guard documentText.size != size else { return }
        documentText.size = size
        applyTextSize()
    }

    private func applyTextSize(beforeReveal: Bool = false) {
        guard let update = documentText.prepare(
            for: webView.url, committed: siteDocument && !isProvisional && problem == nil,
            login: loginInProgress, revealed: device.access.canReveal
        ) else { return }
        // Hold a new document until WebKit has applied the presentation hint,
        // but never unmount or hide an open page when only its font changes.
        if beforeReveal { preparingText = true }
        NavigationBridge.apply(update, to: webView) { [weak self] succeeded in
            guard let self, self.documentText.finish(update, succeeded: succeeded) else { return }
            if self.preparingText { self.preparingText = false }
        }
    }

    func returnHome() {
        guard problem != nil, device.access.canReveal else { return }
        recovery = PageRecovery()
        retry()
    }

    func retry() {
        guard device.access.canReveal, !started || problem != nil else { return }
        started = true
        isProvisional = true
        selectedTab = nil
        siteDocument = false
        loginInProgress = false
        problem = nil
        webView.stopLoading()
        progress = 0
        // Never use reload(), which can resubmit a form or a login callback.
        navigation = webView.load(recovery.request)
        if navigation == nil { show(.loadFailed) }
    }

    func navigate(to tab: FomoTab) {
        guard device.access.canReveal, selectedTab != nil, siteDocument, !openingPage, !loginInProgress,
              problem == nil,
              FomoNavigation.isSite(webView.url) else { return }
        NavigationBridge.send(tab, to: webView)
    }

    func discardExternalLink() {
        if externalLink != nil { externalLink = nil }
    }

    func openExternalLink(_ url: URL) {
        discardExternalLink()
        guard device.access.canReveal else { return }
        UIApplication.shared.open(url) { [weak self] success in
            if !success { self?.externalOpenFailed = true }
        }
    }

    func dismissExternalError() {
        externalOpenFailed = false
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if action.targetFrame?.isMainFrame == false {
            decisionHandler(.allow)
            return
        }
        let clickedSiteLink = action.navigationType == .linkActivated && isTrusted(action.sourceFrame)
        let destination = FomoNavigation.destination(
            for: action.request.url, linkedFromSite: clickedSiteLink, inLoginFlow: loginInProgress
        )
        switch destination {
        case .site, .login:
            if action.targetFrame == nil && !action.sourceFrame.isMainFrame {
                decisionHandler(.cancel)
                return
            }
            if destination == .login || FomoNavigation.isSiteLogin(action.request.url) {
                loginInProgress = true
            }
            if action.targetFrame == nil {
                decisionHandler(.cancel)
                if action.request.httpMethod == "GET" {
                    webView.load(action.request)
                } else {
                    show(.blockedNavigation)
                }
            } else {
                recovery.begin(action.request, inLoginFlow: loginInProgress)
                decisionHandler(.allow)
            }
        case .externalLink:
            decisionHandler(.cancel)
            if device.access.canReveal { externalLink = action.request.url }
        case .blocked:
            decisionHandler(.cancel)
            if action.sourceFrame.isMainFrame || navigation != nil { show(.blockedNavigation) }
        }
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        guard response.isForMainFrame else {
            decisionHandler(.allow)
            return
        }
        let url = response.response.url
        let destination = FomoNavigation.destination(for: url)
        guard destination == .site || destination == .login else {
            decisionHandler(.cancel)
            show(.blockedNavigation)
            return
        }

        let status = (response.response as? HTTPURLResponse)?.statusCode ?? 200
        let signInPage = status == 401 || status == 403
        if let failure = PageProblem.http(status) {
            decisionHandler(.cancel)
            show(failure)
            return
        }
        guard response.canShowMIMEType else {
            decisionHandler(.cancel)
            show(.unsupportedContent)
            return
        }

        loginInProgress = signInPage || destination == .login || FomoNavigation.isSiteLogin(url)
        if loginInProgress { recovery = PageRecovery() }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        self.navigation = navigation
        isProvisional = true
        documentText.reset()
        preparingText = false
        problem = nil
        refreshProgress()
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let navigation, self.navigation === navigation, problem == nil else { return }
        selectedTab = nil
        siteDocument = !loginInProgress && FomoNavigation.isSite(webView.url)
        recovery.commit(webView.url, siteDocument: siteDocument)
        isProvisional = false
        applyTextSize(beforeReveal: true)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let navigation, self.navigation === navigation else { return }
        self.navigation = nil
        isProvisional = false
        progress = nil
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(navigation, error: error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(navigation, error: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        show(.processExited)
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        guard message.name == FomoNavigation.bridgeName, message.webView === webView,
              siteDocument, problem == nil, FomoNavigation.isSite(webView.url), FomoNavigation.isSite(frame.request.url),
              let selection = FomoNavigation.selection(
                from: message.body, isMainFrame: frame.isMainFrame, scheme: origin.protocol,
                host: origin.host, port: origin.port == 0 ? nil : origin.port
              ) else { return }
        switch selection {
        case .tab(let tab):
            if selectedTab != tab { selectedTab = tab }
        case .hidden:
            if selectedTab != nil { selectedTab = nil }
        }
    }

    private func isTrusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && FomoNavigation.isSite(frame.request.url) && FomoNavigation.isSiteOrigin(
            scheme: origin.protocol, host: origin.host, port: origin.port == 0 ? nil : origin.port
        )
    }

    private func refreshProgress() {
        guard navigation != nil, problem == nil else { return }
        progress = webView.estimatedProgress
    }

    private func fail(_ navigation: WKNavigation?, error: Error) {
        guard let navigation, self.navigation === navigation else { return }
        self.navigation = nil
        isProvisional = false
        progress = nil
        guard let failure = PageProblem.network(error as NSError) else {
            // A cancelled provisional navigation can leave a document in place.
            if siteDocument {
                loginInProgress = false
                applyTextSize(beforeReveal: true)
            }
            else if !loginInProgress { show(.loadFailed) }
            return
        }
        show(failure)
    }

    private func show(_ problem: PageProblem) {
        recovery.stop(problem)
        documentText.reset()
        preparingText = false
        discardExternalLink()
        navigation = nil
        siteDocument = false
        selectedTab = nil
        isProvisional = false
        progress = nil
        self.problem = problem
    }
}

@MainActor
private final class ScriptMessageReceiver: NSObject, WKScriptMessageHandler {
    weak var session: FomoWebSession?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        session?.receive(message)
    }
}
