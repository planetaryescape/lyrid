import Foundation
import Network

@MainActor final class ChatGPTCallback {
  nonisolated static let scheme = "marginalia-chatgpt"
  nonisolated static let page = "/api/chatgpt/callback"
  nonisolated private static let path = "/auth/callback"
  nonisolated private static let limit = 16_384
  private var listener: NWListener?

  func open() async throws -> URL {
    let listener = try start(on: .any)
    self.listener = listener
    let states = AsyncStream<NWListener.State> { states in
      listener.stateUpdateHandler = { states.yield($0) }
    }
    listener.start(queue: .main)
    for await state in states {
      switch state {
      case .ready:
        guard let port = listener.port,
          let url = URL(string: "http://127.0.0.1:\(port.rawValue)\(Self.path)")
        else { throw ReaderError.service }
        keep(listener, on: port)
        return url
      case .failed(let error), .waiting(let error): throw error
      case .cancelled: throw CancellationError()
      default: continue
      }
    }
    throw CancellationError()
  }

  func close() {
    listener?.stateUpdateHandler = nil
    listener?.cancel()
    listener = nil
  }

  private func start(on port: NWEndpoint.Port) throws -> NWListener {
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
    let listener = try NWListener(using: parameters)
    listener.newConnectionHandler = { connection in
      connection.start(queue: .main)
      Self.read(connection, after: Data())
    }
    return listener
  }

  private func keep(_ listener: NWListener, on port: NWEndpoint.Port) {
    listener.stateUpdateHandler = { [weak self] state in
      guard case .failed = state else { return }
      MainActor.assumeIsolated {
        guard let self, self.listener === listener else { return }
        listener.cancel()
        guard let next = try? self.start(on: port) else { return }
        self.listener = next
        self.keep(next, on: port)
        next.start(queue: .main)
      }
    }
  }

  nonisolated private static func read(_ connection: NWConnection, after earlier: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: limit) { data, _, done, error in
      let request = earlier + (data ?? Data())
      let text = String(decoding: request, as: UTF8.self)
      guard text.contains("\r\n") || done || error != nil || request.count >= limit else {
        read(connection, after: request)
        return
      }
      connection.send(
        content: Data(reply(to: text).utf8),
        completion: .contentProcessed { _ in connection.cancel() })
    }
  }

  nonisolated static func reply(to request: String) -> String {
    let line = request.prefix { !$0.isNewline }.split(separator: " ")
    let end = "Content-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    guard line.count == 3, line[0] == "GET", line[1].hasPrefix(path + "?") else {
      return "HTTP/1.1 404 Not Found\r\n" + end
    }
    let answer = line[1].dropFirst(path.count)
    return "HTTP/1.1 302 Found\r\nLocation: \(scheme)://callback\(answer)\r\n" + end
  }

  nonisolated static func completion(_ url: URL) throws -> [String: Any] {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    var result = [String: Any]()
    for (name, key) in [
      ("state", "state"), ("code", "code"), ("error", "error"), ("client_id", "clientId"),
    ] {
      if let value = items.first(where: { $0.name == name })?.value { result[key] = value }
    }
    let page = AccountReader.internalPage(url) && url.path == Self.page
    guard url.scheme == scheme || page, result["state"] != nil else { throw ReaderError.service }
    return result
  }
}
