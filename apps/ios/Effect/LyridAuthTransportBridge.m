#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_REMAP_MODULE(LyridAuthTransport, LyridAuthTransport, NSObject)

RCT_EXTERN_METHOD(sendRequest:(NSString *)requestId
                  serverOrigin:(NSString *)serverOrigin
                  sessionHandle:(NSString *)sessionHandle
                  authBase:(NSString *)authBase
                  url:(NSString *)url
                  method:(NSString *)method
                  body:(NSString *)body
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(beginStagedAttempt:(NSString *)serverOrigin
                  sessionHandle:(NSString *)sessionHandle
                  authBase:(NSString *)authBase
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(sendStagedRequest:(NSString *)requestId
                  attemptId:(NSString *)attemptId
                  serverOrigin:(NSString *)serverOrigin
                  sessionHandle:(NSString *)sessionHandle
                  authBase:(NSString *)authBase
                  url:(NSString *)url
                  method:(NSString *)method
                  body:(NSString *)body
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(commitStagedCredentials:(NSString *)attemptId
                  serverOrigin:(NSString *)serverOrigin
                  sessionHandle:(NSString *)sessionHandle
                  authBase:(NSString *)authBase
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(discardStagedCredentials:(NSString *)attemptId
                  serverOrigin:(NSString *)serverOrigin
                  sessionHandle:(NSString *)sessionHandle
                  authBase:(NSString *)authBase
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(cancelRequest:(NSString *)requestId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearCredentials:(NSString *)serverOrigin
                  sessionHandle:(NSString *)sessionHandle
                  authBase:(NSString *)authBase
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
