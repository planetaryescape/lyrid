import Foundation
import React

@objc(LyridPost)
public final class LyridPost: NSObject, RCTBridgeModule, URLSessionTaskDelegate {
  private let session: URLSession = {
    let settings = URLSessionConfiguration.ephemeral
    settings.httpShouldSetCookies = false
    settings.httpCookieStorage = nil
    settings.urlCache = nil
    settings.urlCredentialStorage = nil
    settings.timeoutIntervalForRequest = 180
    return URLSession(configuration: settings)
  }()

  public static func moduleName() -> String! { "LyridPost" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc(send:url:headers:body:resolve:reject:)
  public func send(
    _ requestId: String, url: String, headers: [String: String], body: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let target = URL(string: url) else {
      reject("invalid_request", "Invalid address", nil)
      return
    }
    var request = URLRequest(url: target)
    request.httpMethod = "POST"
    request.allHTTPHeaderFields = headers
    request.httpBody = Data(body.utf8)
    let task = session.dataTask(with: request) { data, response, error in
      guard error == nil, let reply = response as? HTTPURLResponse else {
        reject("network", "Request failed", error)
        return
      }
      var received: [String: String] = [:]
      for (name, value) in reply.allHeaderFields {
        received[String(describing: name).lowercased()] = String(describing: value)
      }
      resolve([
        "status": reply.statusCode,
        "headers": received,
        "body": String(decoding: data ?? Data(), as: UTF8.self),
      ])
    }
    task.delegate = self
    task.taskDescription = requestId
    task.resume()
  }

  @objc(cancel:)
  public func cancel(_ requestId: String) {
    session.getAllTasks { tasks in
      tasks.first { $0.taskDescription == requestId }?.cancel()
    }
  }

  public func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
