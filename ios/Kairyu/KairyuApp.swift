import SwiftUI
import WebKit

@main
struct KairyuApp: App {
    var body: some Scene {
        WindowGroup { TaskBox() }
    }
}

private struct TaskBox: View {
    @AppStorage("serverOrigin") private var serverOrigin = "https://kairyu-dot-app.by-youhei.workers.dev"
    @State private var input = ""
    @State private var formError = ""
    @State private var loadError = false
    @State private var showingSettings = false
    @State private var reloadID = UUID()

    var body: some View {
        NavigationStack {
            Group {
                if let server = origin(serverOrigin) {
                    ZStack {
                        TaskBoxWebView(server: server, loadError: $loadError)
                            .id(reloadID)
                        if loadError {
                            VStack(spacing: 14) {
                                Image(systemName: "wifi.exclamationmark")
                                    .font(.title)
                                Text("タスク箱に接続できません")
                                    .font(.headline)
                                Button("再読み込み") {
                                    loadError = false
                                    reloadID = UUID()
                                }
                                .buttonStyle(.borderedProminent)
                            }
                            .padding(30)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18))
                        }
                    }
                } else {
                    VStack(spacing: 16) {
                        Image(systemName: "tray")
                            .font(.largeTitle)
                        Text("カイリューのタスク箱")
                            .font(.title2.bold())
                        Text("Cloudflareにデプロイした接続先を設定してください。")
                            .multilineTextAlignment(.center)
                            .foregroundStyle(.secondary)
                        Button("接続先を設定", action: openSettings)
                            .buttonStyle(.borderedProminent)
                    }
                    .padding(20)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button(action: openSettings) {
                        Label("接続先の設定", systemImage: "server.rack")
                    }
                }
            }
        }
        .sheet(isPresented: $showingSettings) {
            NavigationStack {
                Form {
                    Section("CloudflareのHTTPS URL") {
                        TextField("https://…workers.dev", text: $input)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                        if !formError.isEmpty {
                            Text(formError).foregroundStyle(.red)
                        }
                    }
                }
                .navigationTitle("接続先")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("キャンセル") { showingSettings = false }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存", action: save)
                    }
                }
            }
            .presentationDetents([.medium, .large])
        }
    }

    private func openSettings() {
        input = serverOrigin
        formError = ""
        showingSettings = true
    }

    private func save() {
        guard let url = origin(input) else {
            formError = "https:// で始まるタスク箱のURLを入力してください。"
            return
        }
        serverOrigin = url.absoluteString
        loadError = false
        reloadID = UUID()
        showingSettings = false
    }
}

private func origin(_ text: String) -> URL? {
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard var parts = URLComponents(string: value),
          parts.scheme == "https",
          let host = parts.host, !host.isEmpty,
          parts.user == nil, parts.password == nil,
          parts.query == nil, parts.fragment == nil,
          parts.path.isEmpty || parts.path == "/" else { return nil }
    parts.path = "/"
    return parts.url
}

private struct TaskBoxWebView: UIViewRepresentable {
    let server: URL
    @Binding var loadError: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(server: server, loadError: $loadError)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.load(URLRequest(url: server))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let server: URL
        let loadError: Binding<Bool>

        init(server: URL, loadError: Binding<Bool>) {
            self.server = server
            self.loadError = loadError
        }

        func webView(
            _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = action.request.url else {
                decisionHandler(.cancel)
                return
            }
            if sameServer(url) && action.targetFrame != nil {
                decisionHandler(.allow)
                return
            }
            if action.navigationType == .linkActivated,
               ["https", "mailto"].contains(url.scheme ?? "") {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }

        private func sameServer(_ url: URL) -> Bool {
            url.scheme == server.scheme
                && url.host?.lowercased() == server.host?.lowercased()
                && (url.port ?? 443) == (server.port ?? 443)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loadError.wrappedValue = false
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled {
                loadError.wrappedValue = true
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled {
                loadError.wrappedValue = true
            }
        }
    }
}
