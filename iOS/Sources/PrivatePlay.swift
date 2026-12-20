import SwiftUI
import AVKit
import MediaPlayer
import Security

struct Video: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let channel: String
}
struct Stream: Decodable {
    let url: URL
    let segments: [[Double]]
}
struct ServerErrorResponse: Decodable { let error: String }
struct APIError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
enum TokenStore {
    static let base: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.privateplay.personal",
        kSecAttrAccount as String: "backend"
    ]
    static func load() -> String {
        var q = base
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess,
              let bytes = result as? Data else { return "" }
        return String(data: bytes, encoding: .utf8) ?? ""
    }
    static func save(_ token: String) throws {
        let data = Data(token.utf8)
        let update = SecItemUpdate(base as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw APIError(message: "Could not update Keychain.") }
        var q = base
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else {
            throw APIError(message: "Could not save token in Keychain.")
        }
    }
}
final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
struct API {
    let base: String
    let token: String
    func request<T: Decodable>(_ path: String, _ query: [URLQueryItem]) async throws -> T {
        guard var components = URLComponents(string: base),
              components.scheme == "https", components.host != nil,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path == "" || components.path == "/" else {
            throw APIError(message: "Enter a trusted HTTPS server URL (no path).")
        }
        guard !token.isEmpty else { throw APIError(message: "Set your server token in Settings.") }
        components.path = path
        components.queryItems = query
        guard let url = components.url else { throw APIError(message: "Invalid server address.") }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            if let http = response as? HTTPURLResponse, http.statusCode == 401 {
                throw APIError(message: "Server rejected your access token.")
            }
            let serverError = try? JSONDecoder().decode(ServerErrorResponse.self, from: data)
            throw APIError(message: serverError?.error ?? "Server could not complete the request. Check its setup and try again.")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
@MainActor final class PlayerState: ObservableObject {
    let player = AVPlayer()
    @Published var current: Video?
    @Published var elapsed: Double = 0
    @Published var duration: Double = 0
    @Published var playing = false
    @Published var problem: String?
    private var segments: [[Double]] = []
    private var skipped = Set<Int>()
    private var observer: Any?
    private var itemStatus: NSKeyValueObservation?
    private var rateObservation: NSKeyValueObservation?
    init() {
        player.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
        observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 600), queue: .main) { [weak self] time in
            Task { @MainActor in self?.tick(time) }
        }
        rateObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in
                guard let self else { return }
                self.playing = self.player.timeControlStatus == .playing
                self.updateNowPlaying()
            }
        }
        let remote = MPRemoteCommandCenter.shared()
        remote.playCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.resume() }; return .success
        }
        remote.pauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.player.pause() }; return .success
        }
        remote.togglePlayPauseCommand.addTarget { [weak self] _ in
            Task { @MainActor in self?.toggle() }; return .success
        }
        remote.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let e = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            Task { @MainActor in self?.seek(e.positionTime) }; return .success
        }
    }
    func start(_ video: Video, stream: Stream) {
        guard stream.url.scheme == "https", stream.url.host != nil,
              stream.url.user == nil, stream.url.password == nil else {
            problem = "Only secure HTTPS media URLs are accepted."; return
        }
        problem = nil; current = video; elapsed = 0; duration = 0
        segments = stream.segments.filter { $0.count == 2 && $0[0].isFinite && $0[1].isFinite && $0[0] >= 0 && $0[1] > $0[0] }
        skipped.removeAll()
        let item = AVPlayerItem(url: stream.url)
        itemStatus = item.observe(\.status, options: [.new]) { [weak self, weak item] _, _ in
            Task { @MainActor in
                guard let self, let item, self.player.currentItem === item else { return }
                if item.status == .failed { self.problem = "Playback unavailable. Try resolving this video again." }
            }
        }
        player.replaceCurrentItem(with: item)
        resume()
    }
    func resume() {
        guard current != nil else { return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
            try AVAudioSession.sharedInstance().setActive(true)
            player.play()
        } catch { problem = "Could not activate audio playback." }
    }
    func stop() {
        player.pause()
        player.replaceCurrentItem(with: nil)
        current = nil; playing = false; problem = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    func toggle() { if playing { player.pause() } else { resume() } }
    func seek(_ target: Double) {
        guard target.isFinite else { return }
        player.seek(to: CMTime(seconds: max(0, duration > 0 ? min(duration, target) : target), preferredTimescale: 600))
    }
    private func tick(_ time: CMTime) {
        let seconds = time.seconds
        guard seconds.isFinite else { return }
        elapsed = seconds
        if let d = player.currentItem?.duration.seconds, d.isFinite, d > 0 { duration = d }
        if playing {
            for (index, segment) in segments.enumerated() where !skipped.contains(index) {
                if seconds >= segment[0] && seconds < segment[1] {
                    skipped.insert(index); seek(segment[1]); break
                }
            }
        }
        updateNowPlaying()
    }
    private func updateNowPlaying() {
        guard let current else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: current.title,
            MPMediaItemPropertyArtist: current.channel,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: elapsed,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(player.rate) : 0
        ]
        if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }
}
struct NativePlayer: UIViewControllerRepresentable {
    let player: AVPlayer
    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let vc = AVPlayerViewController()
        vc.player = player
        vc.allowsPictureInPicturePlayback = true
        vc.canStartPictureInPictureAutomaticallyFromInline = true
        return vc
    }
    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) { vc.player = player }
}
@main @MainActor struct PrivatePlayApp: App {
    @StateObject private var media = PlayerState()
    var body: some Scene { WindowGroup { MainView().environmentObject(media).preferredColorScheme(.dark) } }
}
@MainActor struct MainView: View {
    @EnvironmentObject var media: PlayerState
    @Environment(\.openURL) private var openURL
    @AppStorage("server") private var server = ""
    @AppStorage("officialSavedIDs") private var collection = Data()
    @AppStorage("collection") private var legacyCollection = Data()
    @State private var query = ""
    @State private var results: [Video] = []
    @State private var busy = false
    @State private var error: String?
    @State private var settings = false
    @State private var savedOnly = false
    @State private var token = TokenStore.load()
    private var savedIDs: [String] { (try? JSONDecoder().decode([String].self, from: collection)) ?? [] }
    private var saved: [Video] { savedIDs.map { id in
        results.first(where: { $0.id == id }) ?? Video(id: id, title: "Saved YouTube video", channel: id)
    } }
    private var api: API { API(base: server, token: token) }
    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let current = media.current {
                    NativePlayer(player: media.player).aspectRatio(16/9, contentMode: .fit)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(current.title).font(.headline).lineLimit(2)
                        HStack {
                            Text(current.channel).font(.caption).foregroundStyle(.secondary)
                            Spacer()
                            Button { media.toggle() } label: {
                                Image(systemName: media.playing ? "pause.fill" : "play.fill").padding(8)
                            }.accessibilityLabel(media.playing ? "Pause" : "Play")
                        }
                    }.padding(.horizontal).padding(.vertical, 9)
                }
                if let warning = media.problem ?? error {
                    Text(warning).font(.footnote).foregroundStyle(.orange).padding(10).frame(maxWidth: .infinity, alignment: .leading)
                }
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Search or paste video link", text: $query)
                        .autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
                        .onSubmit { Task { await search() } }
                    Button { Task { await search() } } label: {
                        Image(systemName: "arrow.right.circle.fill").font(.title2)
                    }.disabled(busy || query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.padding(12).background(.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 14)).padding()
                Picker("Collection", selection: $savedOnly) {
                    Text("Discover").tag(false); Text("Saved").tag(true)
                }.pickerStyle(.segmented).padding(.horizontal)
                if !savedOnly && !results.isEmpty {
                    Text("YouTube search results · Opens in YouTube").font(.caption).foregroundStyle(.secondary).padding(.top, 8)
                }
                if busy { ProgressView("Connecting…").padding() }
                if (savedOnly ? saved : results).isEmpty && !busy {
                    ContentUnavailableView(savedOnly ? "No saved videos" : "Find something to play",
                        systemImage: savedOnly ? "bookmark" : "play.rectangle",
                        description: Text(savedOnly ? "Bookmark videos to find them here." : "Search YouTube or paste an authorized HTTPS media link."))
                } else {
                    List(savedOnly ? saved : results) { video in
                        HStack(spacing: 14) {
                            Button { Task { await play(video) } } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: "play.rectangle.fill").font(.title2).foregroundStyle(.teal)
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(video.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary).lineLimit(2)
                                        Text(video.channel).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: 0)
                                }.contentShape(Rectangle())
                            }.buttonStyle(.plain).disabled(busy)
                            Button { toggleSaved(video) } label: {
                                Image(systemName: saved.contains(where: { $0.id == video.id }) ? "bookmark.fill" : "bookmark")
                            }.buttonStyle(.borderless).accessibilityLabel("Toggle bookmark")
                        }.padding(.vertical, 5)
                    }.listStyle(.plain)
                }
            }
            .navigationTitle("PrivatePlay")
            .toolbar { ToolbarItem(placement: .topBarTrailing) {
                Button { settings = true } label: { Image(systemName: "gearshape") }.accessibilityLabel("Settings")
            }}
            .sheet(isPresented: $settings) {
                NavigationStack {
                    Form {
                        Section("Private server") {
                            TextField("https://your-server", text: $server).textContentType(.URL)
                                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            SecureField("Access token", text: $token).textContentType(.password)
                        }
                        Section("Privacy") {
                            Text("Search uses the official YouTube Data API. Videos open in YouTube or your browser. Your server does not receive Google account credentials. Direct authorized media can play in PrivatePlay.").font(.footnote)
                            Link("YouTube Terms of Service", destination: URL(string: "https://www.youtube.com/t/terms")!)
                            Link("Google Privacy Policy", destination: URL(string: "https://policies.google.com/privacy")!)
                            Button("Clear saved videos", role: .destructive) { collection = Data() }
                        }
                    }.navigationTitle("Settings").toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") {
                                do { try TokenStore.save(token); settings = false }
                                catch { self.error = error.localizedDescription }
                            }
                        }
                    }
                }.presentationDetents([.medium, .large])
            }
        }.tint(.teal).onAppear {
            if !legacyCollection.isEmpty {
                let legacy = (try? JSONDecoder().decode([Video].self, from: legacyCollection)) ?? []
                var ids = savedIDs
                for video in legacy where video.id.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil && !ids.contains(video.id) { ids.append(video.id) }
                collection = (try? JSONEncoder().encode(ids)) ?? Data()
                legacyCollection = Data()
            }
        }
    }
    private func toggleSaved(_ video: Video) {
        var list = savedIDs
        if list.contains(video.id) { list.removeAll { $0 == video.id } }
        else { list.insert(video.id, at: 0) }
        collection = (try? JSONEncoder().encode(list)) ?? Data()
    }
    private func youtubeID(_ text: String) -> String? {
        guard let u = URLComponents(string: text), let host = u.host?.lowercased() else { return nil }
        let id: String?
        if host == "youtu.be" { id = u.path.split(separator: "/").first.map(String.init) }
        else if ["youtube.com", "www.youtube.com", "m.youtube.com"].contains(host) {
            if u.path == "/watch" { id = u.queryItems?.first { $0.name == "v" }?.value }
            else if u.path.hasPrefix("/shorts/") || u.path.hasPrefix("/live/") { id = u.path.split(separator: "/").dropFirst().first.map(String.init) }
            else { id = nil }
        } else { return nil }
        guard let id, id.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil else { return nil }
        return id
    }
    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !busy else { return }
        error = nil; savedOnly = false
        if let id = youtubeID(text) {
            await play(Video(id: id, title: "YouTube video", channel: "")); return
        }
        if let url = URL(string: text), url.scheme == "https", url.host != nil {
            let video = Video(id: text, title: url.lastPathComponent.isEmpty ? "Direct media" : url.lastPathComponent, channel: url.host ?? "")
            media.start(video, stream: Stream(url: url, segments: [])); return
        }
        busy = true; defer { busy = false }
        do { results = try await api.request("/search", [URLQueryItem(name: "q", value: text)]) }
        catch { self.error = error.localizedDescription }
    }
    private func play(_ video: Video) async {
        guard !busy else { return }
        error = nil; busy = true; defer { busy = false }
        if let url = URL(string: video.id), url.scheme == "https", url.host != nil {
            media.start(video, stream: Stream(url: url, segments: [])); return
        }
        guard video.id.range(of: "^[A-Za-z0-9_-]{11}$", options: .regularExpression) != nil else {
            error = "Invalid YouTube video ID."; return
        }
        var components = URLComponents()
        components.scheme = "https"; components.host = "www.youtube.com"; components.path = "/watch"
        components.queryItems = [URLQueryItem(name: "v", value: video.id)]
        guard let url = components.url else { return }
        media.stop()
        openURL(url)
    }
}
