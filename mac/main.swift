// Composer 64: the Mac app. One window with a WKWebView that shows the page served by server.py, real menus,
// CoreMIDI passed to the page (WKWebView has no Web MIDI), and the helper started and stopped with the app.
//
// Self test (never shows a window, never makes a sound):
//   Composer64 --selftest [picture.png]
import Cocoa
import WebKit
import CoreMIDI

let PYTHON = ["/Library/Frameworks/Python.framework/Versions/3.12/bin/python3", "/opt/homebrew/bin/python3", "/usr/local/bin/python3"].first { FileManager.default.fileExists(atPath: $0) } ?? "/usr/bin/python3"
let LOG_CAP = 256 * 1024

// ------------------------------------------------------------------------------------------------ the helper process
final class Helper {
    var proc: Process?
    var port = 0, token = "", url: URL?
    // everything the helper prints is read for as long as it runs, so a chatty helper can never fill a pipe and hang
    private let lock = NSLock()
    private(set) var errBytes = 0, outBytes = 0
    private var logBytes = 0, lastErr = Data(), logFH: FileHandle?
    var logPath = ""

    private func log(_ d: Data, _ tag: String) {            // lock is held. The log file stops growing at LOG_CAP.
        guard let fh = logFH else { return }
        if logBytes >= LOG_CAP { return }
        let room = LOG_CAP - logBytes
        let part = d.prefix(room)
        fh.write(part); logBytes += part.count
        if logBytes >= LOG_CAP { fh.write(Data("\n[log full: the rest of the helper's output is thrown away]\n".utf8)) }
    }

    func start(root: String, songs: String?, data: String?, env extra: [String: String] = [:], quietParent: Bool = false) throws {
        let p = Process()
        // the downloadable app carries its own helper; a development build runs server.py from the source folder
        let own = (Bundle.main.resourcePath ?? "") + "/helper/composer64"
        let packed = FileManager.default.isExecutableFile(atPath: own)
        p.executableURL = URL(fileURLWithPath: packed ? own : FileManager.default.fileExists(atPath: PYTHON) ? PYTHON : "/usr/bin/python3")
        var args = (packed ? [] : [root + "/server.py"]) + ["--parent-pid", String(getpid())]
        if let s = songs { args += ["--songs-dir", s] }
        if let d = data { args += ["--data-dir", d] }
        p.arguments = args
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        for (k, v) in extra { env[k] = v }
        p.environment = env
        logPath = NSTemporaryDirectory() + "composer64-helper-\(getpid()).log"
        FileManager.default.createFile(atPath: logPath, contents: nil)
        logFH = FileHandle(forWritingAtPath: logPath)
        let out = Pipe(), err = Pipe()
        p.standardOutput = out; p.standardError = err
        let sem = DispatchSemaphore(value: 0)
        var first: String? = nil, buf = Data(), gotLine = false
        out.fileHandleForReading.readabilityHandler = { [unowned self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; sem.signal(); return }
            self.lock.lock(); defer { self.lock.unlock() }
            self.outBytes += d.count
            if !gotLine {
                buf.append(d)
                if let nl = buf.firstIndex(of: 10) { first = String(data: buf[..<nl], encoding: .utf8); gotLine = true; buf = Data(); sem.signal() }
            } else { self.log(d, "out") }
        }
        err.fileHandleForReading.readabilityHandler = { [unowned self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil; return }
            self.lock.lock(); defer { self.lock.unlock() }
            self.errBytes += d.count
            self.lastErr = Data((self.lastErr + d).suffix(600))
            self.log(d, "err")
        }
        try p.run()
        proc = p
        _ = sem.wait(timeout: .now() + 15)
        lock.lock(); let line = first; let tail = String(data: lastErr, encoding: .utf8) ?? ""; lock.unlock()
        guard let l = line, let obj = try? JSONSerialization.jsonObject(with: Data(l.utf8)) as? [String: Any],
              let prt = obj["port"] as? Int, let tok = obj["token"] as? String, let u = obj["url"] as? String else {
            stop(); throw NSError(domain: "Composer64", code: 1, userInfo: [NSLocalizedDescriptionKey: "The Composer 64 helper did not start. " + tail.suffix(300)])
        }
        port = prt; token = tok; url = URL(string: u)
    }
    func counts() -> (err: Int, out: Int, log: Int) { lock.lock(); defer { lock.unlock() }; return (errBytes, outBytes, logBytes) }
    func stop() {
        guard let p = proc else { return }
        if p.isRunning { p.terminate(); let t = Date().addingTimeInterval(3); while p.isRunning && Date() < t { Thread.sleep(forTimeInterval: 0.05) }; if p.isRunning { kill(p.processIdentifier, SIGKILL) } }
        (p.standardOutput as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        (p.standardError as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        proc = nil
    }
    var pid: Int32 { proc?.processIdentifier ?? 0 }
}

// ------------------------------------------------------------------------------------------------ MIDI
final class Midi {
    var client = MIDIClientRef(), port = MIDIPortRef()
    weak var app: AppDelegate?
    var names: [String] = []
    func start(_ app: AppDelegate) {
        self.app = app
        MIDIClientCreateWithBlock("Composer 64" as CFString, &client) { [weak self] note in
            if note.pointee.messageID == .msgSetupChanged { DispatchQueue.main.async { self?.scan() } }
        }
        MIDIInputPortCreateWithBlock(client, "Composer 64 input" as CFString, &port) { [weak self] list, _ in
            var pkt = list.pointee.packet
            for _ in 0..<list.pointee.numPackets {
                let n = Int(pkt.length)
                withUnsafeBytes(of: pkt.data) { raw in
                    var i = 0
                    while i < n {
                        let st = raw[i]
                        if st >= 0xF0 { i += 1; continue }                       // system messages: skip
                        let len = (st & 0xF0) == 0xC0 || (st & 0xF0) == 0xD0 ? 2 : 3
                        if i + len > n { break }
                        let d1 = raw[i + 1], d2 = len > 2 ? raw[i + 2] : 0
                        let js = "window.c64MidiIn && window.c64MidiIn(\(st),\(d1),\(d2))"
                        DispatchQueue.main.async { self?.app?.eval(js) }
                        i += len
                    }
                }
                pkt = MIDIPacketNext(&pkt).pointee
            }
        }
        scan()
    }
    func scan() {
        names = []
        for i in 0..<MIDIGetNumberOfSources() {
            let src = MIDIGetSource(i)
            MIDIPortConnectSource(port, src, nil)
            var nm: Unmanaged<CFString>?
            MIDIObjectGetStringProperty(src, kMIDIPropertyDisplayName, &nm)
            names.append((nm?.takeRetainedValue() as String?) ?? "MIDI device")
        }
        publish()
    }
    func publish() {
        let data = (try? JSONSerialization.data(withJSONObject: names)) ?? Data("[]".utf8)
        app?.eval("window.c64MidiDevices && window.c64MidiDevices(\(String(data: data, encoding: .utf8) ?? "[]"))")
    }
}

// ------------------------------------------------------------------------------------------------ scripts put into the page
// Every run: tell the page which region the Mac is set to (new songs use NTSC in the USA, Canada, Mexico and Japan, PAL elsewhere).
func regionScript() -> String {
    let r = Locale.current.regionCode ?? ""
    return "window.c64Region = \(String(reflecting: r));"
}
// Only added by --selftest, never in normal use: everything the page plays goes through an analyser and then a gain of 0,
// so the test measures the sound without any of it reaching the speakers. The page's own code is not changed.
let SILENT_SCRIPT = #"""
(() => {
  window.c64SelfTest = true;
  window.__errs = [];
  addEventListener('error', e => window.__errs.push('error: ' + e.message));
  addEventListener('unhandledrejection', e => window.__errs.push('rejection: ' + ((e.reason && e.reason.message) || e.reason)));
  const ce = console.error.bind(console); console.error = (...a) => { window.__errs.push('console.error: ' + a.join(' ')); ce(...a); };
  const Orig = window.AudioContext || window.webkitAudioContext;
  let proto = Orig.prototype, desc = null;
  while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, 'destination'))) proto = Object.getPrototypeOf(proto);
  const realDest = desc.get;
  window.__ctxs = [];
  class Silent extends Orig {
    constructor(o) {
      super(o);
      const tap = this.createAnalyser(); tap.fftSize = 4096; tap.smoothingTimeConstant = 0;
      const mute = this.createGain(); mute.gain.value = 0;
      tap.connect(mute); mute.connect(realDest.call(this));
      Object.defineProperty(this, 'destination', { value: tap });
      window.__tap = tap; window.__mute = mute; window.__ctxs.push(this);
    }
  }
  window.AudioContext = Silent; window.webkitAudioContext = Silent;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { this.muted = true; this.volume = 0; return play.apply(this, arguments); };
  // level and pitch of what the page plays, read at the analyser (before the silent gain)
  window.__measure = () => {
    const t = window.__tap, b = new Float32Array(t.fftSize); t.getFloatTimeDomainData(b);
    let s = 0, pk = 0; for (const x of b) { s += x * x; pk = Math.max(pk, Math.abs(x)); }
    const rms = Math.sqrt(s / b.length), sr = t.context.sampleRate;
    let freq = 0;
    if (rms > 1e-4) {
      const minLag = Math.floor(sr / 2000), maxLag = Math.floor(sr / 50), N = b.length - maxLag, corr = [];
      let best = 0;
      for (let lag = minLag; lag <= maxLag; lag++) { let c = 0; for (let i = 0; i < N; i++) c += b[i] * b[i + lag]; corr[lag] = c; if (c > best) best = c; }
      for (let lag = minLag + 1; lag < maxLag; lag++) if (corr[lag] >= 0.9 * best && corr[lag] >= corr[lag - 1] && corr[lag] >= corr[lag + 1]) { freq = sr / lag; break; }
    }
    return { rms, peak: pk, freq };
  };
})();
"""#

// ------------------------------------------------------------------------------------------------ the app
final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    let helper = Helper(), midi = Midi()
    var window: NSWindow!, web: WKWebView!
    var selftest: String? = nil
    var terminating = false
    var openPanelAsked = 0                      // self test: counts file pickers that were asked for (and answered with "cancel")

    func eval(_ js: String, _ done: ((Any?, Error?) -> Void)? = nil) { web?.evaluateJavaScript(js, completionHandler: done) }

    func applicationDidFinishLaunching(_ n: Notification) {
        let root = (Bundle.main.object(forInfoDictionaryKey: "Composer64Root") as? String) ?? FileManager.default.currentDirectoryPath
        var songs: String? = nil, data: String? = nil
        var env: [String: String] = [:]
        if selftest != nil {   // a test run never touches the real songs folder, and the helper is asked to write 1 MB to both pipes
            let t = NSTemporaryDirectory() + "composer64-selftest-\(getpid())"
            songs = t + "/Songs"; data = t + "/Data"
            env["COMPOSER64_TEST_SPAM"] = "1048576"; env["COMPOSER64_NO_OPEN"] = "1"; env["COMPOSER64_NO_GAMES"] = "1"
        }
        do { try helper.start(root: root, songs: songs, data: data, env: env) } catch {
            let a = NSAlert(); a.messageText = "Composer 64 could not start"; a.informativeText = error.localizedDescription + "\n\nQuit and open the app again. If it keeps happening, download Composer 64 again."; a.runModal(); NSApp.terminate(nil); return
        }
        let cfg = WKWebViewConfiguration()
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.mediaTypesRequiringUserActionForPlayback = []     // sound may start at once; the page also wakes the audio on the first click, key or MIDI note
        cfg.userContentController.addUserScript(WKUserScript(source: regionScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if selftest != nil { cfg.userContentController.addUserScript(WKUserScript(source: SILENT_SCRIPT, injectionTime: .atDocumentStart, forMainFrameOnly: true)) }
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: cfg)
        web.navigationDelegate = self; web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        let scr = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w = min(1500, scr.width - 40), h = min(950, scr.height - 40)
        window = NSWindow(contentRect: NSRect(x: scr.minX + 20, y: scr.minY + 20, width: w, height: h), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Composer 64"; window.minSize = NSSize(width: 1100, height: 720)
        window.backgroundColor = NSColor(red: 0.07, green: 0.07, blue: 0.11, alpha: 1)
        window.contentView = web; window.delegate = self; window.isReleasedWhenClosed = false
        if selftest == nil { window.setFrameAutosaveName("Composer64Main") }
        buildMenus()
        web.load(URLRequest(url: helper.url!))
        midi.start(self)
        if selftest == nil { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
        else {
            NSApp.setActivationPolicy(.prohibited)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { Task { @MainActor in await self.runSelfTest() } }
        }
    }

    // ---------------------------------------------------------------------------------------- quitting
    enum Quit { case quit(String), keepWorking(String) }
    /// Decides what quitting does. Nothing unsaved: quit. Unsaved: save first, then quit. The save fails: ask, and the person decides.
    func quitDecision(ask: @escaping (String) -> Bool) async -> Quit {
        func unsaved() async -> Bool { await js("window.c64 && window.c64.hasUnsaved ? window.c64.hasUnsaved() : false") as? Bool == true }
        if !(await unsaved()) { return .quit("nothing unsaved") }
        _ = await ajs("try { await window.c64.flush(); } catch (e) {} return true;")
        for _ in 0..<12 { if !(await unsaved()) { return .quit("saved just now") }; try? await Task.sleep(nanoseconds: 150_000_000) }
        let msg = "Your last changes are not saved yet. Composer 64 could not save the song just now. If you quit, the last few changes are lost. An earlier version is still in your songs folder."
        return ask(msg) ? .quit("quit anyway after a failed save") : .keepWorking("failed save, person chose to keep working")
    }
    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        if terminating || selftest != nil || web == nil { return .terminateNow }
        terminating = true
        Task { @MainActor in
            let d = await self.quitDecision(ask: { msg in
                let a = NSAlert(); a.messageText = "Your last changes are not saved yet"
                a.informativeText = String(msg.dropFirst("Your last changes are not saved yet. ".count))
                a.addButton(withTitle: "Keep working"); a.addButton(withTitle: "Quit anyway")
                return a.runModal() == .alertSecondButtonReturn
            })
            switch d {
            case .quit: NSApp.reply(toApplicationShouldTerminate: true)
            case .keepWorking: self.terminating = false; NSApp.reply(toApplicationShouldTerminate: false)
            }
        }
        return .terminateLater
    }
    func applicationWillTerminate(_ n: Notification) { helper.stop() }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }

    // ---------------------------------------------------------------------------------------- WKWebView delegate
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.host == "127.0.0.1" || u.scheme == "about" || u.scheme == "blob" || u.scheme == "data" { decisionHandler(.allow) }
        else { if let u = a.request.url { NSWorkspace.shared.open(u) }; decisionHandler(.cancel) }
    }
    func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        if selftest != nil { openPanelAsked += 1; completionHandler(nil); return }     // the test answers "cancel" and never shows a panel
        let o = NSOpenPanel(); o.allowsMultipleSelection = p.allowsMultipleSelection; o.canChooseDirectories = false
        o.beginSheetModal(for: window) { r in completionHandler(r == .OK ? o.urls : nil) }
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) { if selftest != nil { completionHandler(); return }; let a = NSAlert(); a.messageText = m; a.runModal(); completionHandler() }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) { if selftest != nil { completionHandler(false); return }; let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel"); completionHandler(a.runModal() == .alertFirstButtonReturn) }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { midi.publish() }

    // ---------------------------------------------------------------------------------------- menus
    @objc func menuCmd(_ s: NSMenuItem) { if let c = s.representedObject as? String { eval("window.c64 && window.c64.menu('\(c)')") } }
    func item(_ title: String, _ cmd: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command]) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: #selector(menuCmd(_:)), keyEquivalent: key); i.keyEquivalentModifierMask = mods; i.representedObject = cmd; i.target = self; return i
    }
    func buildMenus() {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) { let mi = NSMenuItem(title: title, action: nil, keyEquivalent: ""); main.addItem(mi); let m = NSMenu(title: title); items.forEach { m.addItem($0) }; mi.submenu = m }
        add("Composer 64", [NSMenuItem(title: "About Composer 64", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""), .separator(),
                            NSMenuItem(title: "Hide Composer 64", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"), .separator(),
                            NSMenuItem(title: "Quit Composer 64", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")])
        add("File", [item("New Song", "new", "n"), item("Open Song...", "open", "o"), item("Import MIDI File...", "midi", "i"), .separator(), item("Save", "save", "s"),
                     item("Save As...", "saveas", "S", [.command, .shift]), .separator(), item("Export...", "export", "e")])
        add("Edit", [item("Undo", "undo", "z"), item("Redo", "redo", "Z", [.command, .shift]), .separator(), item("Cut", "cut", "x"), item("Copy", "copy", "c"), item("Paste", "paste", "v"), item("Select All", "selectall", "a")])
        add("Transport", [item("Play / Stop (Space)", "play", "", [])])
        let wm = NSMenuItem(title: "Window", action: nil, keyEquivalent: ""); main.addItem(wm); let w = NSMenu(title: "Window"); wm.submenu = w
        w.addItem(NSMenuItem(title: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")); w.addItem(NSMenuItem(title: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")); NSApp.windowsMenu = w
        add("Help", [item("Composer 64 Help", "help", "?")])
        NSApp.mainMenu = main
    }
    /// Runs a menu item through the real menu (the same call the menu bar makes), returns false if the item does not exist.
    func fire(_ menu: String, _ title: String) -> Bool {
        guard let m = NSApp.mainMenu?.items.first(where: { $0.title == menu })?.submenu, let i = m.items.firstIndex(where: { $0.title == title }) else { return false }
        m.performActionForItem(at: i); return true
    }

    // ---------------------------------------------------------------------------------------- self test helpers
    func js(_ s: String) async -> Any? {
        await withCheckedContinuation { c in web.evaluateJavaScript(s) { r, e in if let e = e { print("     js error: \(e.localizedDescription)") }; c.resume(returning: r) } }
    }
    /// Runs the body as an async function in the page (it may await) and returns its result.
    func ajs(_ body: String) async -> Any? {
        do { return try await web.callAsyncJavaScript(body, arguments: [:], in: nil, contentWorld: .page) }
        catch { print("     js error: \(error.localizedDescription)"); return nil }
    }
    func obj(_ body: String) async -> [String: Any] {
        guard let s = await ajs(body) as? String, let d = s.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return o
    }
    func num(_ o: [String: Any], _ k: String) -> Double { (o[k] as? NSNumber)?.doubleValue ?? .nan }
    func wait(_ ms: UInt64) async { try? await Task.sleep(nanoseconds: ms * 1_000_000) }
    func page(_ s: String) async -> String {
        guard let r = await js(s) else { return "nil" }
        if let n = r as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() { return n.boolValue ? "true" : "false" }
        return "\(r)"
    }

    // ---------------------------------------------------------------------------------------- the self test
    var fails = 0
    func say(_ ok: Bool, _ s: String) { print((ok ? "ok   " : "FAIL ") + s); if !ok { fails += 1 } }
    func I(_ d: Double) -> Int { d.isFinite ? Int(d) : -1 }
    func f2(_ x: Double) -> String { String(format: "%.3f", x) }

    func runSelfTest() async {
        // ---- page and helper
        var ready = false
        for _ in 0..<60 { if (await js("!!(window.c64 && window.c64.ready)") as? Bool) == true { ready = true; break }; await wait(400) }
        say(ready, "page loaded from the helper at 127.0.0.1:\(helper.port) and window.c64.ready is true")
        if !ready { finish(); return }
        say(helper.proc?.isRunning == true, "the helper process is running (pid \(helper.pid))")
        say(window.isVisible == false && NSApp.activationPolicy() == .prohibited, "no window is on screen (isVisible false, activation policy prohibited)")
        say(await js("typeof window.c64SelfTest === 'boolean' && window.c64SelfTest") as? Bool == true, "the silent test mode came only from the script this self test injected (normal runs add none)")
        say(web.configuration.mediaTypesRequiringUserActionForPlayback.isEmpty, "WKWebView configuration: mediaTypesRequiringUserActionForPlayback is empty, so macOS does not block the first sound")
        let region = await page("window.c64Region")
        say(region == (Locale.current.regionCode ?? ""), "the page was told the Mac's region: \(region) gives \(await page("window.__c64.S.project.region")) for a new song")
        say(await page("document.querySelectorAll('#grid canvas, #kbCanvas').length") == "2", "the grid canvas and the piano canvas exist in the page")

        // ---- sound: first user actions wake the audio, and everything goes through an analyser and a gain of 0
        say(await page("window.__ctxs.length") == "0", "before the first click, key or MIDI note, no AudioContext exists yet (nothing can play)")
        let g = await obj("""
        const sleep = ms => new Promise(r => setTimeout(r, ms)); const o = {};
        const run = async (why, fire) => {
          const ctx = window.__c64.getCtx(); if (ctx) { await ctx.suspend(); }
          fire(); let c = null;
          for (let i = 0; i < 40; i++) { c = window.__c64.getCtx(); if (c && c.state === 'running') break; await sleep(100); }
          o[why] = c ? c.state : 'none';
        };
        await run('pointer', () => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
        await run('key', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })));
        await run('midi', () => { window.c64MidiIn(0x90, 60, 100); });
        window.c64MidiIn(0x80, 60, 0);
        const c = window.__c64.getCtx();
        o.kicks = window.__kicks; o.destIsTap = c.destination === window.__tap; o.gain = window.__mute.gain.value; o.rate = c.sampleRate; o.ctxCount = window.__ctxs.length;
        o.errs = window.__errs.slice();
        return JSON.stringify(o);
        """)
        say((g["pointer"] as? String) == "running", "first pointerdown: the AudioContext was created and its state is \(g["pointer"] ?? "?") (sample rate \(I(num(g, "rate"))) Hz)")
        say((g["key"] as? String) == "running", "after a suspend, a key press brought the AudioContext back: state \(g["key"] ?? "?")")
        say((g["midi"] as? String) == "running", "after a suspend, a MIDI note-on brought the AudioContext back: state \(g["midi"] ?? "?")")
        say((g["destIsTap"] as? Bool) == true && num(g, "gain") == 0 && num(g, "ctxCount") == 1, "output path: ctx.destination is the test analyser, the gain to the real output is \(I(num(g, "gain"))), \(I(num(g, "ctxCount"))) AudioContext in the page")
        say(((g["errs"] as? [Any]) ?? ["?"]).isEmpty, "no page, rejection or console errors while the audio and the worklet module started (\((g["errs"] as? [Any])?.count ?? -1) errors)")

        // ---- a held note: level and pitch at the analyser, then silence after release
        let n = await obj("""
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        for (let i = 0; i < 80 && !document.querySelector('#tour .card'); i++) await sleep(100);   // the first-run walkthrough picks the Melody track when it opens
        const tour = !!document.querySelector('#tour .card');
        const S = window.__c64.S; const inst = S.project.tracks[S.track].inst;
        window.c64MidiIn(0x90, 60, 100); await sleep(500);
        const held = window.__measure(); const held2 = (await sleep(200), window.__measure());
        const held3 = (await sleep(200), window.__measure());
        const heldN = window.__c64.live.heldSet().size;
        window.c64MidiIn(0x80, 60, 0);
        const after = []; let t = 0;
        for (const at of [300, 800, 1600, 2600]) { await sleep(at - t); t = at; after.push(window.__measure().rms); }
        return JSON.stringify({ inst, tour, heldN, rms: Math.max(held.rms, held2.rms, held3.rms), freq: [held.freq, held2.freq, held3.freq], after, errs: window.__errs.length });
        """)
        let fr = (n["freq"] as? [NSNumber])?.map { $0.doubleValue } ?? []
        let heldRms = num(n, "rms"), after = (n["after"] as? [NSNumber])?.map { $0.doubleValue } ?? [1]
        say(heldRms > 0.01, "MIDI note 60 held 0.9 s on instrument '\(n["inst"] ?? "?")': signal at the analyser has an RMS of \(f2(heldRms)) (needs more than 0.010)")
        say((n["tour"] as? Bool) == true && num(n, "heldN") == 1, "the first-run walkthrough was open before the note, and 1 note was still held after 0.9 s")
        let pitchOK = fr.count == 3 && fr.allSatisfy { abs($0 - 261.63) / 261.63 < 0.04 }
        say(pitchOK, "pitch measured at the analyser: \(fr.map { String(format: "%.1f", $0) }.joined(separator: ", ")) Hz in three readings, all must be within 4 percent of note 60, 261.6 Hz")
        say((after.last ?? 1) < max(0.002, heldRms * 0.05), "after note-off the RMS fell: \(after.map { f2($0) }.joined(separator: ", ")) at 0.3, 0.8, 1.6 and 2.6 s (last must be under 5 percent of \(f2(heldRms)))")

        // ---- an example song plays for about 5 seconds
        let p = await obj("""
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const tok = document.querySelector('meta[name=c64-token]').content;
        const r = await fetch('/api/gamesong', { method: 'POST', headers: { 'X-Token': tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'examples/Boss at the Gate.c64song' }) }).then(r => r.json());
        const proj = r.project; proj.title = 'Selftest song'; await window.__c64.FI.newSong(proj);
        const S = window.__c64.S, P = S.project; const expect = P.bpm * P.rows_per_beat / 60;
        window.c64.menu('play'); await sleep(700);
        const lv = [[9, -9], [9, -9], [9, -9]], pos = [], rms = [];
        for (let i = 0; i < 20; i++) { await sleep(250); pos.push([performance.now(), S.playRow]);
          const l = S.levels || []; for (let j = 0; j < 3; j++) if (l[j] != null) { lv[j][0] = Math.min(lv[j][0], l[j]); lv[j][1] = Math.max(lv[j][1], l[j]); }
          rms.push(window.__measure().rms); }
        const a = pos[0], b = pos[pos.length - 1];
        return JSON.stringify({ bpm: P.bpm, expect, rate: (b[1] - a[1]) / ((b[0] - a[0]) / 1000), from: a[1], to: b[1], secs: (b[0] - a[0]) / 1000, lv, playing: S.playing, rmsMax: Math.max(...rms), rmsMin: Math.min(...rms), errs: window.__errs.slice(), hint: document.querySelector('#hint').textContent });
        """)
        let rate = num(p, "rate"), expect = num(p, "expect")
        say((p["playing"] as? Bool) == true, "'Boss at the Gate' (\(I(num(p, "bpm"))) BPM) is playing after \(f2(num(p, "secs"))) s")
        say(abs(rate - expect) / expect < 0.15, "the playing position moved from row \(I(num(p, "from"))) to row \(I(num(p, "to"))) in \(f2(num(p, "secs"))) s = \(f2(rate)) rows per second, the song's tempo gives \(f2(expect)) (within 15 percent)")
        let lv = (p["lv"] as? [[NSNumber]]) ?? []
        let moved = lv.map { $0.count == 2 ? $0[1].doubleValue - $0[0].doubleValue : 0 }
        say(moved.count == 3 && moved.allSatisfy { $0 > 0.05 }, "the three voice levels each changed during playback: ranges \(moved.map { f2($0) }.joined(separator: ", "))")
        say(num(p, "rmsMax") > 0.01, "the analyser signal during the song reached an RMS of \(f2(num(p, "rmsMax"))) (lowest \(f2(num(p, "rmsMin"))))")
        say(((p["errs"] as? [Any]) ?? ["?"]).isEmpty, "no page, rejection or worklet errors during playback (\((p["errs"] as? [Any])?.count ?? -1) errors; hint line says: \(p["hint"] ?? "")")

        // ---- edit a note and change the tempo while it plays
        let e = await obj("""
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const S = window.__c64.S, P = S.project; const rate0 = P.bpm * P.rows_per_beat / 60;
        const pos1 = S.playRow; window.__c64.edit('Selftest edit', p => { p.tracks[0].notes[3].note += 2; });
        await sleep(400); const pos2 = S.playRow;
        const tempo = document.querySelector('#tempo'); const bpm0 = P.bpm; tempo.value = String(bpm0 + 30); tempo.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(600); const pos3 = S.playRow;
        return JSON.stringify({ pos1, pos2, pos3, playing: S.playing, bpm0, bpm: S.project.bpm, rate0, rate1: S.project.bpm * S.project.rows_per_beat / 60, rms: window.__measure().rms });
        """)
        let p1 = num(e, "pos1"), p2 = num(e, "pos2"), p3 = num(e, "pos3")
        say(p2 >= p1 && p2 - p1 <= num(e, "rate0") * 0.4 * 1.6 + 3, "editing a note while playing: position went from row \(I(p1)) to \(I(p2)) in 0.4 s (no restart, no jump)")
        say(num(e, "bpm") == num(e, "bpm0") + 30 && p3 >= p2 && p3 - p2 <= num(e, "rate1") * 0.6 * 1.6 + 3 && (e["playing"] as? Bool) == true, "changing the tempo from \(I(num(e, "bpm0"))) to \(I(num(e, "bpm"))) BPM while playing: position went from row \(I(p2)) to \(I(p3)) in 0.6 s and it is still playing")
        say(num(e, "rms") > 0.005, "sound kept coming after the edit and the tempo change (analyser RMS \(f2(num(e, "rms"))))")
        _ = await ajs("window.c64.menu('play'); return 1")        // stop through the Transport menu command
        await wait(300)
        say(await page("window.__c64.S.playing") == "false", "the play command a second time stopped the song (S.playing is false)")

        // ---- Export WAV, through the real Export dialog
        let w = await obj("""
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        // a short song for this: a hidden, throttled window makes long renders very slow, which says nothing about the sound
        const pr = window.__c64.E.emptyProject(); pr.title = 'Selftest wav'; pr.bars = 2; await window.__c64.FI.newSong(pr);
        window.__c64.edit('Selftest wav notes', p => { const t = p.tracks[0]; t.notes = [{ row: 0, len: 8, note: 60, inst: t.inst, chord: null }, { row: 16, len: 8, note: 64, inst: t.inst, chord: null }]; });
        window.c64.menu('export'); await sleep(400);
        const dlg = document.querySelector('.dlg'); const boxes = [...dlg.querySelectorAll('input[type=checkbox]')];
        for (const b of boxes) { const want = b.value === 'wav'; if (b.checked !== want) b.click(); }
        const t0 = performance.now(); document.querySelector('#exGo').click();
        let res = null; for (let i = 0; i < 600; i++) { await sleep(200); res = document.querySelector('#exResult'); if (res && (/^Done/.test(res.textContent) || res.querySelector('.err'))) break; }
        const txt = res ? res.textContent : '';
        return JSON.stringify({ secs: (performance.now() - t0) / 1000, txt, err: !!(res && res.querySelector('.err')) });
        """)
        let wtxt = (w["txt"] as? String) ?? ""
        say((w["err"] as? Bool) == false && wtxt.contains(".wav"), "Export dialog with only .wav ticked finished in \(f2(num(w, "secs"))) s inside WKWebView: \"\(wtxt.prefix(90))\"")
        let wf = FileManager.default.enumerator(atPath: NSTemporaryDirectory() + "composer64-selftest-\(getpid())/Songs/Exports")?.compactMap { $0 as? String }.filter { $0.hasSuffix(".wav") } ?? []
        var wavInfo = "no .wav found"; var wavOK = false
        if let rel = wf.first, let d = FileManager.default.contents(atPath: NSTemporaryDirectory() + "composer64-selftest-\(getpid())/Songs/Exports/" + rel), d.count > 44 {
            let rate = d.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 24, as: UInt32.self) }
            var peak: Int16 = 0; d.dropFirst(44).withUnsafeBytes { (b: UnsafeRawBufferPointer) in let s = b.bindMemory(to: Int16.self); var i = 0; while i < s.count { peak = max(peak, abs(s[i] == Int16.min ? Int16.max : s[i])); i += 41 } }
            let secs = Double(d.count - 44) / 2.0 / 2.0 / Double(rate)
            wavOK = String(data: d.prefix(4), encoding: .ascii) == "RIFF" && String(data: d[8..<12], encoding: .ascii) == "WAVE" && peak > 1000 && secs > 2
            wavInfo = "\(rel): RIFF/WAVE header, \(rate) Hz, \(d.count) bytes, about \(Int(secs)) s if stereo, peak \(peak) of 32767"
        }
        say(wavOK, "the saved file was read back by the app: \(wavInfo)")

        // ---- the real menu: every item, through NSMenu, with the result checked in the page
        await menuTests()

        // ---- the helper printed 1 MB to stderr and stdout, and still answers
        for _ in 0..<40 { if helper.counts().err >= 1_000_000 && helper.counts().out >= 1_000_000 { break }; await wait(250) }
        let c = helper.counts()
        say(c.err >= 1_000_000 && c.out >= 1_000_000, "pipe drain: the app read \(c.err) bytes from the helper's stderr and \(c.out) from its stdout (the helper wrote 1,048,576 to each)")
        let logSize = (try? FileManager.default.attributesOfItem(atPath: helper.logPath)[.size] as? Int) ?? -1
        say(logSize > 0 && logSize <= LOG_CAP + 200, "the helper log file stopped growing at its cap: \(logSize) bytes (cap \(LOG_CAP))")
        let st = await ajs("const r = await fetch('/api/info', { headers: { 'X-Token': document.querySelector('meta[name=c64-token]').content } }); return r.status")
        say((st as? Int) == 200, "after the 1 MB of helper output, GET /api/info answers with status \(st.map { "\($0)" } ?? "nil")")

        // ---- a picture of the page
        let snap = await takePicture()
        say(snap.ok, snap.text)

        // ---- quitting: saved song, unsaved song, failed save
        await quitTests()

        // ---- helper stops when the app is killed
        await orphanTest()
        finish()
    }

    func menuTests() async {
        func has(_ m: String, _ t: String) -> Bool { NSApp.mainMenu?.items.first(where: { $0.title == m })?.submenu?.items.contains(where: { $0.title == t }) ?? false }
        let all: [(String, String)] = [("File", "New Song"), ("File", "Open Song..."), ("File", "Import MIDI File..."), ("File", "Save"), ("File", "Save As..."), ("File", "Export..."),
            ("Edit", "Undo"), ("Edit", "Redo"), ("Edit", "Cut"), ("Edit", "Copy"), ("Edit", "Paste"), ("Edit", "Select All"), ("Transport", "Play / Stop (Space)"), ("Help", "Composer 64 Help")]
        say(all.allSatisfy { has($0.0, $0.1) }, "the menu bar has all \(all.count) items: New Song, Open Song, Import MIDI, Save, Save As, Export, Undo, Redo, Cut, Copy, Paste, Select All, Play/Stop, Help (plus the app, Window items)")
        _ = await ajs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1")

        // New Song
        let before = await page("window.__c64.FI.F.name")
        _ = fire("File", "New Song"); await wait(900)
        let after = await page("window.__c64.FI.F.name")
        say(after != before && after != "nil", "File > New Song: the open song changed from \"\(before)\" to \"\(after)\"")
        // Open Song
        _ = fire("File", "Open Song..."); await wait(500)
        say(await page("!!document.querySelector('#songList')") == "true", "File > Open Song...: the Songs dialog with its list is open in the page")
        _ = await ajs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1"); await wait(200)
        // Import MIDI
        let asked = openPanelAsked
        _ = fire("File", "Import MIDI File..."); await wait(700)
        say(openPanelAsked == asked + 1, "File > Import MIDI File...: WKWebView asked for a file picker \(openPanelAsked - asked) time (the test answered Cancel, no panel shown)")
        // Undo / Redo / Select All / Cut / Copy / Paste
        _ = await ajs("const S = window.__c64.S; S.sel.clear(); window.__c64.edit('Selftest notes', p => { p.tracks[S.track].notes = [{ row: 0, len: 2, note: 60, inst: p.tracks[S.track].inst, chord: null }, { row: 8, len: 2, note: 64, inst: p.tracks[S.track].inst, chord: null }, { row: 16, len: 2, note: 67, inst: p.tracks[S.track].inst, chord: null }]; }); return 1"); await wait(200)
        func cnt() async -> String { await page("window.__c64.S.project.tracks[window.__c64.S.track].notes.length") }
        say(await cnt() == "3", "set up: the current track has 3 notes")
        _ = fire("Edit", "Undo"); await wait(300)
        say(await cnt() == "0", "Edit > Undo: the 3 notes were taken back (\(await cnt()) notes now)")
        _ = fire("Edit", "Redo"); await wait(300)
        say(await cnt() == "3", "Edit > Redo: the 3 notes came back (\(await cnt()) notes now)")
        _ = fire("Edit", "Select All"); await wait(300)
        say(await page("window.__c64.S.sel.size") == "3", "Edit > Select All: \(await page("window.__c64.S.sel.size")) of 3 notes are selected")
        _ = fire("Edit", "Copy"); await wait(300)
        let clipSet = await page("!!window.__c64.S.clip"), cntCopy = await cnt()
        say(clipSet == "true" && cntCopy == "3", "Edit > Copy: the clipboard holds the notes and the track still has \(cntCopy)")
        _ = fire("Edit", "Cut"); await wait(300)
        say(await cnt() == "0", "Edit > Cut: the notes were removed (\(await cnt()) left)")
        _ = fire("Edit", "Paste"); await wait(300)
        say(await cnt() == "3", "Edit > Paste: the notes came back (\(await cnt()) on the track)")
        // Save
        _ = await ajs("window.__c64.edit('Selftest dirty', p => { p.tracks[0].notes = [{ row: 4, len: 2, note: 50, inst: p.tracks[0].inst, chord: null }]; }); return 1")
        say(await page("window.c64.hasUnsaved()") == "true", "set up: after an edit the song has unsaved changes")
        _ = fire("File", "Save"); await wait(900)
        say(await page("window.c64.hasUnsaved()") == "false", "File > Save: no unsaved changes remain; the page says \"\(await page("document.querySelector('#saveState').textContent"))\"")
        // Save As
        _ = fire("File", "Save As..."); await wait(500)
        say(await page("!!document.querySelector('.dlg input')") == "true", "File > Save As...: a name box is open in the page")
        _ = await ajs("const i = document.querySelector('.dlg input'); i.value = 'Selftest copy'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.dlg footer .primary').click(); return 1"); await wait(900)
        say(await page("window.__c64.FI.F.name") == "Selftest copy", "File > Save As...: the song is now named \"\(await page("window.__c64.FI.F.name"))\"")
        // Export
        _ = fire("File", "Export..."); await wait(500)
        say(await page("!!document.querySelector('#exGo')") == "true", "File > Export...: the Export dialog with its Export button is open")
        _ = await ajs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1"); await wait(200)
        // Play / Stop
        _ = fire("Transport", "Play / Stop (Space)"); await wait(900)
        say(await page("window.__c64.S.playing") == "true", "Transport > Play / Stop: the song is playing")
        _ = fire("Transport", "Play / Stop (Space)"); await wait(500)
        say(await page("window.__c64.S.playing") == "false", "Transport > Play / Stop again: the song stopped")
        // Help
        _ = fire("Help", "Composer 64 Help"); await wait(700)
        say(await page("!!document.querySelector('.dlg .help')") == "true", "Help > Composer 64 Help: the help page is open in the page")
        _ = await ajs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1")
    }

    func takePicture() async -> (ok: Bool, text: String) {
        await withCheckedContinuation { c in
            web.takeSnapshot(with: WKSnapshotConfiguration()) { img, err in
                var ok = false; var text = "page picture failed: \(err?.localizedDescription ?? "no image")"
                if let img = img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                    let out = (self.selftest ?? "").isEmpty ? NSTemporaryDirectory() + "composer64-selftest.png" : self.selftest!
                    try? png.write(to: URL(fileURLWithPath: out)); ok = png.count > 20000
                    text = "a picture of the page was saved: \(Int(img.size.width))x\(Int(img.size.height)), \(png.count) bytes, \(out)"
                }
                c.resume(returning: (ok, text))
            }
        }
    }

    func quitTests() async {
        var asked: String? = nil
        // a saved song
        _ = await ajs("try { await window.c64.flush(); } catch (e) {} return 1"); await wait(300)
        asked = nil
        var d = await quitDecision(ask: { m in asked = m; return false })
        if case .quit(let why) = d, asked == nil { say(true, "quit with a saved song: quits at once, no question (\(why))") } else { say(false, "quit with a saved song: expected to quit without asking") }
        // an unsaved song
        _ = await ajs("window.__c64.edit('Selftest unsaved', p => { p.tracks[1].notes = [{ row: 2, len: 2, note: 55, inst: p.tracks[1].inst, chord: null }]; }); return 1")
        let dirty = await page("window.c64.hasUnsaved()")
        asked = nil
        d = await quitDecision(ask: { m in asked = m; return false })
        let nowDirty = await page("window.c64.hasUnsaved()")
        if case .quit(let why) = d, asked == nil { say(dirty == "true" && nowDirty == "false", "quit with an unsaved song: it was unsaved (\(dirty)), the app saved it first (unsaved now \(nowDirty)) and then quits without asking (\(why))") } else { say(false, "quit with an unsaved song: expected save then quit") }
        // a failed save: the helper is gone, so saving cannot work
        helper.stop(); await wait(300)
        _ = await ajs("window.__c64.edit('Selftest failed save', p => { p.tracks[1].notes = [{ row: 6, len: 2, note: 57, inst: p.tracks[1].inst, chord: null }]; }); return 1")
        asked = nil
        d = await quitDecision(ask: { m in asked = m; return false })
        if case .keepWorking(let why) = d, let a = asked { say(true, "quit with a failed save (helper stopped): the app asked \"\(a.prefix(70))...\" and, answered Keep working, did not quit (\(why))") } else { say(false, "quit with a failed save: expected a question and no quit") }
        asked = nil
        d = await quitDecision(ask: { m in asked = m; return true })
        if case .quit(let why) = d, asked != nil { say(true, "quit with a failed save, answered Quit anyway: quits (\(why))") } else { say(false, "quit with a failed save, answered Quit anyway: expected to quit") }
    }

    /// Starts a second copy of this app in a mode that only starts the helper, kills that copy with SIGKILL, and waits for the helper to exit by itself.
    func orphanTest() async {
        let child = Process(); child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]); child.arguments = ["--orphan-test"]
        let pipe = Pipe(); child.standardOutput = pipe
        do { try child.run() } catch { say(false, "orphan test: could not start the second copy of the app"); return }
        var line = ""
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline && !line.contains("\n") { let d = pipe.fileHandleForReading.availableData; if d.isEmpty { try? await Task.sleep(nanoseconds: 100_000_000) } else { line += String(data: d, encoding: .utf8) ?? "" } }
        guard let hp = Int32(line.split(separator: " ").last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""), kill(hp, 0) == 0 else { say(false, "orphan test: the second copy did not report a running helper (\(line))"); child.terminate(); return }
        kill(child.processIdentifier, SIGKILL); child.waitUntilExit()
        let t0 = Date(); var gone = false
        while Date().timeIntervalSince(t0) < 12 { if kill(hp, 0) != 0 { gone = true; break }; try? await Task.sleep(nanoseconds: 200_000_000) }
        say(gone, "after SIGKILL of the second app copy (pid \(child.processIdentifier)), its helper (pid \(hp)) exited by itself after \(String(format: "%.1f", Date().timeIntervalSince(t0))) s")
        if !gone { kill(hp, SIGKILL) }
        try? FileManager.default.removeItem(atPath: NSTemporaryDirectory() + "composer64-orphan-\(child.processIdentifier)")
    }

    func finish() {
        helper.stop()
        try? FileManager.default.removeItem(atPath: helper.logPath)
        try? FileManager.default.removeItem(atPath: NSTemporaryDirectory() + "composer64-selftest-\(getpid())")
        print(fails == 0 ? "selftest passed" : "selftest FAILED (\(fails))")
        exit(fails == 0 ? 0 : 1)
    }
}

// ------------------------------------------------------------------------------------------------ start
setvbuf(stdout, nil, _IOLBF, 0)
let args = CommandLine.arguments
if args.contains("--orphan-test") {
    // only for the self test: start the helper like the real app does, say its pid, then wait to be killed
    let h = Helper()
    let root = (Bundle.main.object(forInfoDictionaryKey: "Composer64Root") as? String) ?? FileManager.default.currentDirectoryPath
    let t = NSTemporaryDirectory() + "composer64-orphan-\(getpid())"
    do { try h.start(root: root, songs: t + "/Songs", data: t + "/Data", env: ["COMPOSER64_NO_OPEN": "1"]) } catch { print("helper failed"); exit(1) }
    print("helper \(h.pid)"); fflush(stdout)
    Thread.sleep(forTimeInterval: 120)
    exit(0)
}
let app = NSApplication.shared
let delegate = AppDelegate()
if let i = args.firstIndex(of: "--selftest") { delegate.selftest = i + 1 < args.count ? args[i + 1] : "" }
app.delegate = delegate
app.setActivationPolicy(delegate.selftest != nil ? .prohibited : .regular)
app.run()
