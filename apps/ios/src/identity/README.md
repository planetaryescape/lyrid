# Reader identity boundary

Provide `PrivateIdentityTransport` to `ReaderIdentityLayer`. There is no live
transport or fallback to global fetch. The supplied transport must enforce its
capabilities before sending: refuse redirects, omit ambient cookies, disable
caching and cancel native work when the request signal aborts. Fetch options and
capability flags alone do not establish those guarantees on iOS.
The transport must not retry requests or log their credentials or bodies.

Replies are limited to 65,536 decoded body bytes. `Streaming` requires a genuine
incremental `Response.body`, not an already buffered body disguised as a stream.
It also requires a runtime `TextDecoder`; otherwise it refuses before sending.
Oversized declared lengths are refused before reading. Streamed bytes are counted
before accumulation, regardless of missing or misleading `Content-Length`.
Overflow aborts the operation and cancels the stream with a `too_large` protocol error.

For nonstreaming replies, `NativeBounded` must advertise a concrete `maxBytes`
greater than zero and no larger than 65,536. Its native implementation must enforce
the smaller of that bound and each request's `maxResponseBytes` while receiving
decoded bytes, before buffering or bridging an oversized payload into JavaScript.
It must reject overflow as `IdentityProtocolError({ reason: "too_large" })`.
The client then relies on that native bound without recounting the buffered text.
Unsupported bounds refuse before sending; a missing stream without an accepted
native bound never falls back to `response.text()`. React Native's plain
whatwg-fetch does not supply this native guarantee and must remain unsupported.
No native implementation is provided here.

`resolveReader(discoveredServer, redactedJwt)` uses Convex 1.46.0 to query
`auth:currentReader`, then `readerBootstrap:readerKey` only after admission.
It returns `Option<AdmittedReader>` containing the branded `readerId` and
`isOwner`, matching the shape expected by #272's `PrivateAuthTransport.resolveReader`.
Email and name are decoded but not returned.

`None` means the backend reported no admitted reader. `IdentityRefused` means
HTTP 401 or the existing structured sign-in refusal, including admission lost
between the two queries. A generic HTTP 403 remains `IdentityHttpError`, not
evidence of session revocation. Failed response-body reads are transport errors,
while completed malformed JSON or envelopes are protocol errors decoded by the SDK.
Raw SDK errors, response bodies and credentials are not retained in failures.
SDK logging is disabled.

Each resolution owns a new SDK client and abort controller. Interruption aborts
the supplied transport and discards completion; finalization clears the client's
credential. There is no retry or token renewal. AuthSession remains responsible
for renewal, revocation handling and server/account/epoch fencing. A future
composition adapter must map these identity failures to #272's auth failures.

Synthetic tests establish SDK request compatibility, cancellation signaling and
per-operation isolation. They do not establish native URLSession isolation,
redirect handling, cookie storage, Keychain behavior or on-device execution.
