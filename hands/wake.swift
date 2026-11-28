import Foundation
import AVFoundation
import Speech

// When spawned by Electron, macOS would treat Electron as the "responsible" app and kill us for lacking a
// speech usage string in Electron's Info.plist. Re-launch ourselves with responsibility disclaimed so TCC
// uses this binary's own embedded Info.plist and asks for "Juno Wake" directly.
var junoWakeChildPid: pid_t = 0
if ProcessInfo.processInfo.environment["JUNO_WAKE_CHILD"] == nil {
  typealias DisclaimFn = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
  var attr: posix_spawnattr_t? = nil
  posix_spawnattr_init(&attr)
  if let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
    _ = unsafeBitCast(sym, to: DisclaimFn.self)(&attr, 1)
  }
  let exe = Bundle.main.executablePath ?? CommandLine.arguments[0]
  var env = ProcessInfo.processInfo.environment
  env["JUNO_WAKE_CHILD"] = "1"
  var envp: [UnsafeMutablePointer<CChar>?] = env.map { strdup("\($0.key)=\($0.value)") }
  envp.append(nil)
  var argv: [UnsafeMutablePointer<CChar>?] = [strdup(exe), nil]
  let rc = posix_spawn(&junoWakeChildPid, exe, nil, &attr, &argv, &envp)
  if rc == 0 {
    for sig in [SIGTERM, SIGINT, SIGHUP] {
      signal(sig) { s in if junoWakeChildPid > 0 { kill(junoWakeChildPid, s) }; exit(0) }
    }
    var status: Int32 = 0
    waitpid(junoWakeChildPid, &status, 0)
    exit(0)
  }
  // Spawn failed: fall through and try in-process.
}


// juno-wake: a tiny always-on wake-word listener. It prints one line protocols
// so the Electron main process can treat it as a disposable child process.

private let emitLock = NSLock()

private func emit(_ line: String) {
  emitLock.lock()
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
  emitLock.unlock()
}

private func cleanError(_ error: Error) -> String {
  return error.localizedDescription
    .replacingOccurrences(of: "\n", with: " ")
    .replacingOccurrences(of: "\r", with: " ")
}

private func isCancellation(_ error: Error) -> Bool {
  let ns = error as NSError
  return ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled
    || ns.localizedDescription.localizedCaseInsensitiveContains("cancel")
}

final class WakeRecognizer: NSObject {
  private let queue = DispatchQueue(label: "juno.wake.serial")
  private let audioEngine = AVAudioEngine()
  private let recognizer: SFSpeechRecognizer?

  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var restartTimer: DispatchSourceTimer?
  private var restartScheduled = false
  private var authorized = false
  private var wantListening = true
  private var running = false
  private var lastWakeAt = Date.distantPast
  private var deniedReported = false

  override init() {
    recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    super.init()
  }

  func begin() {
    SFSpeechRecognizer.requestAuthorization { [weak self] status in
      guard let self = self else { return }
      self.queue.async {
        switch status {
        case .authorized:
          self.authorized = true
          self.startWhenMicAuthorizedLocked()
        case .denied, .restricted:
          self.reportDeniedLocked()
        case .notDetermined:
          self.reportDeniedLocked()
        @unknown default:
          self.reportDeniedLocked()
        }
      }
    }
  }

  func pause() {
    queue.async {
      self.wantListening = false
      self.stopLocked()
    }
  }

  func resume() {
    queue.async {
      self.wantListening = true
      self.startLocked()
    }
  }

  private func reportDeniedLocked() {
    guard !deniedReported else { return }
    deniedReported = true
    emit("error speech-denied")
  }

  private func startWhenMicAuthorizedLocked() {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized:
      emit("ready")
      startLocked()
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
        guard let self = self else { return }
        self.queue.async {
          if granted {
            emit("ready")
            self.startLocked()
          } else {
            emit("error mic-denied")
          }
        }
      }
    default:
      emit("error mic-denied")
    }
  }

  private func startLocked() {
    guard wantListening, authorized, !running else { return }
    guard let recognizer = recognizer else {
      emit("error speech-unavailable")
      return
    }
    guard recognizer.isAvailable else {
      emit("error speech-unavailable")
      return
    }

    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    if recognizer.supportsOnDeviceRecognition {
      req.requiresOnDeviceRecognition = true
    }

    do {
      let input = audioEngine.inputNode
      input.removeTap(onBus: 0)
      let format = input.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else {
        emit("error audio-input-unavailable")
        return
      }

      request = req
      input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        req.append(buffer)
      }
      audioEngine.prepare()
      try audioEngine.start()
      running = true
      startTaskLocked(recognizer: recognizer, request: req)
      scheduleTimerLocked()
    } catch {
      emit("error audio-\(cleanError(error))")
      stopLocked()
    }
  }

  private func startTaskLocked(recognizer: SFSpeechRecognizer, request req: SFSpeechAudioBufferRecognitionRequest) {
    task?.cancel()
    task = recognizer.recognitionTask(with: req) { [weak self] result, error in
      guard let self = self else { return }
      let transcript = result?.bestTranscription.formattedString
      let isFinal = result?.isFinal ?? false
      let taskError = error
      self.queue.async {
        guard self.running, self.request === req else { return }

        if let transcript = transcript, self.containsWakePhrase(transcript) {
          let now = Date()
          if now.timeIntervalSince(self.lastWakeAt) > 1.2 {
            self.lastWakeAt = now
            emit("wake")
          }
          self.restartLocked()
          return
        }

        if let err = taskError {
          if !isCancellation(err) {
            emit("error speech-\(cleanError(err))")
          }
          self.scheduleRestartLocked()
        } else if isFinal {
          self.scheduleRestartLocked()
        }
      }
    }
  }

  private func containsWakePhrase(_ transcript: String) -> Bool {
    let normalized = transcript.lowercased()
      .replacingOccurrences(of: "[^a-z\\s]+", with: " ", options: .regularExpression)
    let words = normalized
      .components(separatedBy: CharacterSet.whitespacesAndNewlines)
      .filter { !$0.isEmpty }
    let tail = Array(words.suffix(4))
    guard !tail.isEmpty else { return false }

    for i in 0..<tail.count {
      if tail[i] == "juno" || tail[i] == "juneau" { return true }
      if i + 1 < tail.count,
         (tail[i] == "june" || tail[i] == "jun"),
         tail[i + 1] == "o" {
        return true
      }
    }
    return false
  }

  private func scheduleTimerLocked() {
    restartTimer?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 50, repeating: 50, leeway: .milliseconds(250))
    timer.setEventHandler { [weak self] in
      guard let self = self, self.running else { return }
      self.restartLocked()
    }
    restartTimer = timer
    timer.resume()
  }

  private func scheduleRestartLocked(_ delay: TimeInterval = 0.7) {
    guard running, wantListening, authorized, !restartScheduled else { return }
    restartScheduled = true
    queue.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self = self else { return }
      self.restartScheduled = false
      if self.running, self.wantListening, self.authorized {
        self.restartLocked()
      }
    }
  }

  private func restartLocked() {
    guard wantListening, authorized else { return }
    stopLocked()
    startLocked()
  }

  private func stopLocked() {
    restartTimer?.cancel()
    restartTimer = nil
    restartScheduled = false
    task?.cancel()
    task = nil
    request?.endAudio()
    request = nil
    audioEngine.inputNode.removeTap(onBus: 0)
    if audioEngine.isRunning {
      audioEngine.stop()
    }
    running = false
  }
}

let listener = WakeRecognizer()
var stdinBuffer = Data()

FileHandle.standardInput.readabilityHandler = { handle in
  let chunk = handle.availableData
  if chunk.isEmpty {
    if !stdinBuffer.isEmpty {
      if let line = String(data: stdinBuffer, encoding: .utf8) {
        dispatchWakeCommand(line, listener: listener)
      }
      stdinBuffer.removeAll()
    }
    exit(0)
  }

  stdinBuffer.append(chunk)
  while let newline = stdinBuffer.firstIndex(of: 10) {
    let lineData = stdinBuffer.subdata(in: 0..<newline)
    stdinBuffer.removeSubrange(0...newline)
    if let line = String(data: lineData, encoding: .utf8) {
      dispatchWakeCommand(line, listener: listener)
    }
  }
}

func dispatchWakeCommand(_ raw: String, listener: WakeRecognizer) {
  switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "pause":
    listener.pause()
  case "resume":
    listener.resume()
  default:
    break
  }
}

listener.begin()
RunLoop.main.run()
