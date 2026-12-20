import AppKit
import WebKit

let serverURL = URL(string: "http://127.0.0.1:8787")!
let defaultRoot = NSString(string: "~/RoboSupurge").expandingTildeInPath   // build.sh derleyen kopyanın yolunu yazar
let defaultPython = "/usr/bin/python3"   // build.sh bulduğu python3 yolunu yazar
let logPath = NSString(string: "~/Library/Logs/RoboBar.log").expandingTildeInPath

// Günlük dosyası bir kez O_APPEND ile açılır; hem log() hem sunucu süreci aynı tanıtıcıyı paylaşır.
let logHandle: FileHandle? = {
    let fd = open(logPath, O_WRONLY | O_CREAT | O_APPEND, 0o644)
    return fd >= 0 ? FileHandle(fileDescriptor: fd, closeOnDealloc: true) : nil
}()

func log(_ s: String) {
    logHandle?.write("[\(Date())] \(s)\n".data(using: .utf8)!)
}

final class Bridge: NSObject, WKScriptMessageHandler {
    weak var delegate: AppDelegate?
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let d = m.body as? [String: Any], let t = d["type"] as? String else { return }
        DispatchQueue.main.async {
            switch t {
            case "openSettings": self.delegate?.openSettings()
            case "openPanel":
                let path = (d["path"] as? String) ?? "/"
                self.delegate?.openPanel(URL(string: path, relativeTo: serverURL)?.absoluteURL ?? serverURL)
            case "openMap": self.delegate?.openMap()
            case "close": self.delegate?.popover.performClose(nil)
            case "closeSettings": self.delegate?.settingsWin?.close()
            case "quit": NSApp.terminate(nil)
            default: break
            }
        }
    }
}

final class UIHandler: NSObject, WKUIDelegate {
    weak var delegate: AppDelegate?
    private func alert(_ msg: String, confirm: Bool) -> Bool {
        // popover .transient ise uyarı açılınca kapanmasın
        let pop = delegate?.popover
        let prev = pop?.behavior
        pop?.behavior = .applicationDefined
        defer { if let p = prev { pop?.behavior = p } }
        let a = NSAlert()
        a.messageText = msg
        a.addButton(withTitle: "Tamam")
        if confirm { a.addButton(withTitle: "Vazgeç") }
        NSApp.activate(ignoringOtherApps: true)
        return a.runModal() == .alertFirstButtonReturn
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        _ = alert(message, confirm: false); completionHandler()
    }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        completionHandler(alert(message, confirm: true))
    }
    // window.open / target=_blank: yerel sunucunun sayfaları uygulama penceresinde, dış adresler tarayıcıda açılır
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let u = a.request.url else { return nil }
        if isLocal(u) { delegate?.openPanel(u) } else { NSWorkspace.shared.open(u) }
        return nil
    }
}

func isLocal(_ u: URL) -> Bool {
    let h = u.host ?? ""
    return (h == serverURL.host || h == "localhost") && u.port == serverURL.port
}

func makeWebView(_ bridge: Bridge, ui: UIHandler, transparent: Bool) -> WKWebView {
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = WKWebsiteDataStore.default()
    cfg.mediaTypesRequiringUserActionForPlayback = []
    cfg.userContentController.add(bridge, name: "robo")
    let wv = WKWebView(frame: .zero, configuration: cfg)
    if transparent { wv.setValue(false, forKey: "drawsBackground") }
    wv.isInspectable = true
    wv.uiDelegate = ui
    wv.underPageBackgroundColor = NSColor(calibratedRed: 0.07, green: 0.07, blue: 0.08, alpha: 1)
    return wv
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate, WKNavigationDelegate, NSWindowDelegate {
    var statusItem: NSStatusItem!
    let popover = NSPopover()
    let bridge = Bridge()
    let ui = UIHandler()
    var popWeb: WKWebView!
    var settingsWin: NSWindow?
    var settingsWeb: WKWebView?
    var mapWin: NSWindow?
    var mapWeb: WKWebView?
    var panelWin: NSWindow?
    var panelWeb: WKWebView?
    var server: Process?
    var startedServer = false
    var retryTimer: Timer?
    var loaded = false
    var polling = false
    var pollTries = 0
    var logStart: UInt64 = 0

    func applicationDidFinishLaunching(_ n: Notification) {
        bridge.delegate = self
        ui.delegate = self
        NSApp.setActivationPolicy(.accessory)
        installMainMenu()
        // Menü çubuğu kimliği: autosaveName olmadan macOS 26 öğeyi "Item-0" olarak izler;
        // ön plandaki uygulamanın menüleri uzayınca en soldaki öğeler (bizimki) gizlenir.
        // Sabit kimlik + sağdaki sistem kümesine yakın konum, ikonu görünür tutar.
        let statusName = "RoboBarStatus"
        let posKey = "NSStatusItem Preferred Position \(statusName)"
        if UserDefaults.standard.object(forKey: posKey) == nil {
            UserDefaults.standard.set(360, forKey: posKey)   // sağ kenardan ~360 pt: pil/Wi-Fi'nin hemen solu
        }
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.autosaveName = statusName
        statusItem.isVisible = true
        if let b = statusItem.button {
            b.image = makeIcon()
            b.target = self
            b.action = #selector(clicked(_:))
            b.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        popWeb = makeWebView(bridge, ui: ui, transparent: true)
        popWeb.navigationDelegate = self
        popWeb.allowsMagnification = false
        let vc = NSViewController()
        vc.view = popWeb
        vc.preferredContentSize = NSSize(width: 600, height: 760)
        popover.contentViewController = vc
        popover.contentSize = NSSize(width: 600, height: 760)
        popover.behavior = .transient
        popover.appearance = NSAppearance(named: .darkAqua)
        popover.delegate = self
        showLoading("Sunucu kontrol ediliyor…")
        clearWebCache { self.ensureServer() }
    }

    // Arayüz dosyaları sunucudan gelir: güncellemeden sonra eski css/js önbellekten kullanılmasın.
    // Yalnız HTTP önbelleği silinir; localStorage (seçimler, tercihler) korunur.
    func clearWebCache(_ done: @escaping () -> Void) {
        let types: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeFetchCache]
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: Date(timeIntervalSince1970: 0)) { done() }
    }

    // Şablon ikon: robot süpürge (disk + lidar + yay)
    func makeIcon() -> NSImage {
        let s = NSSize(width: 18, height: 18)
        let img = NSImage(size: s, flipped: false) { r in
            NSColor.black.setStroke(); NSColor.black.setFill()
            let c = NSBezierPath(ovalIn: NSRect(x: 1.5, y: 1.5, width: 15, height: 15))
            c.lineWidth = 1.5; c.stroke()
            let t = NSBezierPath(ovalIn: NSRect(x: 6, y: 6.2, width: 6, height: 6)); t.fill()
            let a = NSBezierPath()
            a.appendArc(withCenter: NSPoint(x: 9, y: 9), radius: 4.6, startAngle: 200, endAngle: 340)
            a.lineWidth = 1.2; a.stroke()
            return true
        }
        img.isTemplate = true
        return img
    }

    // MARK: sunucu
    func pythonPath() -> String {
        let d = UserDefaults.standard
        if let p = d.string(forKey: "pythonPath"), FileManager.default.isExecutableFile(atPath: p) { return p }
        return defaultPython
    }
    func rootPath() -> String { UserDefaults.standard.string(forKey: "projectRoot") ?? defaultRoot }

    // Sağlık denetimi cihazı beklemeyen statik bir rotaya yapılır (/api/state cihaz hazır olana dek bekleyebilir).
    func checkServer(_ done: @escaping (Bool) -> Void) {
        var req = URLRequest(url: serverURL.appendingPathComponent("menubar/"))
        req.timeoutInterval = 8
        req.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            let ok = (resp as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async { done(ok) }
        }.resume()
    }

    func ensureServer() {
        guard !polling else { return }
        checkServer { up in
            if up { self.loadPopover(); return }
            if self.server == nil || !(self.server?.isRunning ?? false) { self.startServer() }
            self.pollTries = 0
            self.pollUntilUp()
        }
    }

    func startServer() {
        if let s = server, s.isRunning { return }
        let p = Process()
        let py = pythonPath()
        if FileManager.default.isExecutableFile(atPath: py) {
            p.executableURL = URL(fileURLWithPath: py)
            p.arguments = ["-m", "robo", "serve", "--host", "127.0.0.1"]
        } else {
            p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
            p.arguments = ["python3", "-m", "robo", "serve", "--host", "127.0.0.1"]
        }
        p.currentDirectoryURL = URL(fileURLWithPath: rootPath())
        if let h = logHandle { p.standardOutput = h; p.standardError = h }
        logStart = (try? logHandle?.offset()) ?? 0
        var env = ProcessInfo.processInfo.environment
        env["PYTHONUNBUFFERED"] = "1"
        // GUI uygulaması kısıtlı PATH ile açılır; harita yeniden kurma (node) için yaygın konumları ekle
        let extra = ["/opt/homebrew/bin", "/usr/local/bin", NSString(string: "~/.local/bin").expandingTildeInPath].joined(separator: ":")
        env["PATH"] = (env["PATH"].map { $0 + ":" } ?? "/usr/bin:/bin:") + extra
        p.environment = env
        do {
            try p.run(); server = p; startedServer = true
            log("sunucu başlatıldı pid=\(p.processIdentifier)")
        } catch { log("sunucu başlatılamadı: \(error)") }
    }

    // Sunucu çıktısındaki "No module named 'x'" hatasını yakala
    func missingModule() -> String? {
        guard let h = FileHandle(forReadingAtPath: logPath) else { return nil }
        defer { try? h.close() }
        let end = (try? h.seekToEnd()) ?? 0
        let from = max(logStart, end > 16384 ? end - 16384 : 0)
        try? h.seek(toOffset: from)
        guard let data = try? h.readToEnd(), let txt = String(data: data, encoding: .utf8) else { return nil }
        guard let r = txt.range(of: "No module named '", options: .backwards) else { return nil }
        let rest = txt[r.upperBound...]
        guard let q = rest.firstIndex(of: "'") else { return nil }
        return String(rest[..<q])
    }

    func pollUntilUp() {
        retryTimer?.invalidate()
        polling = true
        retryTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: false) { _ in
            if let s = self.server, !s.isRunning, let mod = self.missingModule() {
                self.polling = false
                let pkg = mod.split(separator: ".").first.map(String.init) ?? mod
                self.showLoading("Eksik Python paketi: <b>\(pkg)</b><br><br>Terminalde şunu çalıştırın:<br><code>pip install -r requirements.txt</code><br><br>Sonra sağ tık → Sunucuyu yeniden başlat.")
                return
            }
            self.checkServer { up in
                if up { self.polling = false; self.loadPopover() }
                else if self.pollTries < 60 { self.pollTries += 1; self.showLoading("Sunucu başlatılıyor… (\(self.pollTries))"); self.pollUntilUp() }
                else { self.polling = false; self.showLoading("Sunucuya ulaşılamadı. Sağ tık → Sunucuyu yeniden başlat.<br>Günlük: ~/Library/Logs/RoboBar.log") }
            }
        }
    }

    func showLoading(_ msg: String) {
        loaded = false
        let html = "<body style='margin:0;background:#121214;color:#ddd;font:14px -apple-system;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:24px'><div>🤖<br><br>\(msg)</div></body>"
        popWeb.loadHTMLString(html, baseURL: nil)
    }

    func loadPopover() {
        loaded = true
        popWeb.load(URLRequest(url: serverURL.appendingPathComponent("menubar/")))
    }

    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        if loaded { loaded = false; showLoading("Bağlantı hatası, yeniden deneniyor…"); pollTries = 0; if !polling { pollUntilUp() } }
    }

    func popoverDidClose(_ n: Notification) {
        if loaded { popWeb.evaluateJavaScript("window.dispatchEvent(new Event('robobar-hide'))", completionHandler: nil) }
    }

    // MARK: durum çubuğu
    @objc func clicked(_ sender: NSStatusBarButton) {
        guard let ev = NSApp.currentEvent else { return }
        if ev.type == .rightMouseUp || ev.modifierFlags.contains(.control) {
            let m = NSMenu()
            m.addItem(withTitle: "Ayarlar…", action: #selector(openSettingsA), keyEquivalent: ",").target = self
            m.addItem(withTitle: "Harita düzenleyici…", action: #selector(openMapA), keyEquivalent: "m").target = self
            m.addItem(withTitle: "Tam panel…", action: #selector(openPanelA), keyEquivalent: "p").target = self
            m.addItem(NSMenuItem.separator())
            m.addItem(withTitle: "Sunucuyu yeniden başlat", action: #selector(restartServer), keyEquivalent: "").target = self
            m.addItem(NSMenuItem.separator())
            m.addItem(withTitle: "Çık", action: #selector(quitA), keyEquivalent: "q").target = self
            statusItem.menu = m
            statusItem.button?.performClick(nil)
            statusItem.menu = nil
            return
        }
        if popover.isShown { popover.performClose(nil); return }
        popover.show(relativeTo: sender.bounds, of: sender, preferredEdge: .minY)
        NSApp.activate(ignoringOtherApps: true)
        popover.contentViewController?.view.window?.makeKey()
        if loaded { popWeb.evaluateJavaScript("window.dispatchEvent(new Event('robobar-show'))", completionHandler: nil) }
        else if !polling { ensureServer() }
    }

    @objc func openSettingsA() { openSettings() }
    @objc func openPanelA() { openPanel() }
    @objc func openMapA() { openMap() }
    @objc func quitA() { NSApp.terminate(nil) }

    @objc func restartServer() {
        log("sunucu yeniden başlatılıyor")
        retryTimer?.invalidate(); polling = false
        showLoading("Sunucu yeniden başlatılıyor…")
        let old = server
        server = nil
        DispatchQueue.global().async {
            if let s = old, s.isRunning {
                s.terminate()
                self.waitExit(s, seconds: 3)
                if s.isRunning { kill(s.processIdentifier, SIGKILL); self.waitExit(s, seconds: 1) }
            } else {
                // bizim başlatmadığımız sunucuyu da durdur
                // bizim başlatmadığımız sunucu: önce kibarca, 4 sn içinde kapanmazsa zorla (port boşalmadan yenisi açılamaz)
                func run(_ tool: String, _ args: [String]) -> Int32 {
                    let p = Process(); p.executableURL = URL(fileURLWithPath: tool); p.arguments = args
                    p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
                    do { try p.run() } catch { return -1 }
                    p.waitUntilExit(); return p.terminationStatus
                }
                _ = run("/usr/bin/pkill", ["-f", "robo serve"])
                let end = Date().addingTimeInterval(4)
                while Date() < end && run("/usr/bin/pgrep", ["-f", "robo serve"]) == 0 { Thread.sleep(forTimeInterval: 0.2) }
                if run("/usr/bin/pgrep", ["-f", "robo serve"]) == 0 { _ = run("/usr/bin/pkill", ["-9", "-f", "robo serve"]); Thread.sleep(forTimeInterval: 0.5) }
            }
            DispatchQueue.main.async { self.clearWebCache { self.startServer(); self.pollTries = 0; self.pollUntilUp() } }
        }
    }

    func waitExit(_ p: Process, seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while p.isRunning && Date() < end { Thread.sleep(forTimeInterval: 0.1) }
    }

    // Tam panel (tüm ayarlar) tarayıcı yerine uygulama penceresinde
    func openPanel(_ url: URL = serverURL) {
        if panelWin == nil {
            let wv = makeWebView(bridge, ui: ui, transparent: false)
            panelWeb = wv
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 820),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: false)
            w.title = "RoboBar Panel"
            w.contentView = wv
            w.isReleasedWhenClosed = false
            w.appearance = NSAppearance(named: .darkAqua)
            w.minSize = NSSize(width: 720, height: 520)
            w.delegate = self
            w.center()
            panelWin = w
            wv.load(URLRequest(url: url))
        } else if panelWeb?.url == nil || panelWeb?.url?.absoluteString == "about:blank" || panelWeb?.url?.path != url.path {
            panelWeb?.load(URLRequest(url: url))
        }
        popover.performClose(nil)
        NSApp.activate(ignoringOtherApps: true)
        panelWin?.makeKeyAndOrderFront(nil)
    }

    func openSettings() {
        if settingsWin == nil {
            let wv = makeWebView(bridge, ui: ui, transparent: false)
            settingsWeb = wv
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 680),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: false)
            w.title = "RoboBar Ayarları"
            w.contentView = wv
            w.isReleasedWhenClosed = false
            w.appearance = NSAppearance(named: .darkAqua)
            w.center()
            settingsWin = w
            wv.load(URLRequest(url: serverURL.appendingPathComponent("menubar/settings.html")))
        } else if settingsWeb?.url == nil {
            settingsWeb?.load(URLRequest(url: serverURL.appendingPathComponent("menubar/settings.html")))
        }
        NSApp.activate(ignoringOtherApps: true)
        settingsWin?.makeKeyAndOrderFront(nil)
    }

    func openMap() {
        let url = serverURL.appendingPathComponent("menubar/map.html")
        if mapWin == nil {
            let wv = makeWebView(bridge, ui: ui, transparent: false)
            mapWeb = wv
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: false)
            w.title = "RoboBar Harita"
            w.contentView = wv
            w.isReleasedWhenClosed = false
            w.appearance = NSAppearance(named: .darkAqua)
            w.minSize = NSSize(width: 900, height: 600)
            w.delegate = self
            w.center()
            mapWin = w
            wv.load(URLRequest(url: url))
        } else if mapWeb?.url == nil || mapWeb?.url?.absoluteString == "about:blank" {
            mapWeb?.load(URLRequest(url: url))
        }
        popover.performClose(nil)
        NSApp.activate(ignoringOtherApps: true)
        mapWin?.makeKeyAndOrderFront(nil)
    }

    // Harita penceresi kapanınca sayfayı boşalt: render döngüsü ve yoklama durur (CPU/ağ harcamaz)
    func windowWillClose(_ n: Notification) {
        guard let w = n.object as? NSWindow else { return }
        let wv = w === mapWin ? mapWeb : w === panelWin ? panelWeb : nil
        wv?.evaluateJavaScript("window.dispatchEvent(new Event('robobar-hide'))", completionHandler: nil)
        wv?.load(URLRequest(url: URL(string: "about:blank")!))
    }

    // Asgari ana menü: web görünümlerinde ⌘Z/⌘C/⌘V/⌘A ve ⌘W, ⌘, ⌘M, ⌘Q çalışsın
    func installMainMenu() {
        let main = NSMenu()
        func add(_ menu: NSMenu, _ title: String, _ sel: Selector?, _ key: String, target: AnyObject? = nil, mods: NSEvent.ModifierFlags = .command) {
            let it = menu.addItem(withTitle: title, action: sel, keyEquivalent: key)
            it.keyEquivalentModifierMask = mods
            it.target = target
        }
        let appItem = NSMenuItem(); main.addItem(appItem)
        let app = NSMenu(title: "RoboBar"); appItem.submenu = app
        add(app, "Ayarlar…", #selector(openSettingsA), ",", target: self)
        add(app, "Harita düzenleyici", #selector(openMapA), "m", target: self)
        add(app, "Tam panel", #selector(openPanelA), "p", target: self)
        app.addItem(.separator())
        add(app, "Çık", #selector(quitA), "q", target: self)
        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Düzen"); editItem.submenu = edit
        add(edit, "Geri Al", Selector(("undo:")), "z")
        add(edit, "Yinele", Selector(("redo:")), "z", mods: [.command, .shift])
        edit.addItem(.separator())
        add(edit, "Kes", #selector(NSText.cut(_:)), "x")
        add(edit, "Kopyala", #selector(NSText.copy(_:)), "c")
        add(edit, "Yapıştır", #selector(NSText.paste(_:)), "v")
        add(edit, "Tümünü Seç", #selector(NSText.selectAll(_:)), "a")
        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Pencere"); winItem.submenu = win
        add(win, "Kapat", #selector(NSWindow.performClose(_:)), "w")
        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }

    func applicationWillTerminate(_ n: Notification) {
        if startedServer, let s = server, s.isRunning {
            s.terminate(); waitExit(s, seconds: 2)
            if s.isRunning { kill(s.processIdentifier, SIGKILL) }
            log("sunucu durduruldu")
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
