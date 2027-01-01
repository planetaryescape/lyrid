#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridIdentityTransport, NSObject)

RCT_EXTERN_METHOD(startRequest:(NSString *)requestId
                  convexOrigin:(NSString *)convexOrigin
                  authorization:(NSString *)authorization
                  clientVersion:(NSString *)clientVersion
                  body:(NSString *)body
                  maxBytes:(nonnull NSNumber *)maxBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(cancelRequest:(NSString *)requestId)

RCT_EXTERN_METHOD(startNoteMutation:(NSString *)requestId
                  convexOrigin:(NSString *)convexOrigin
                  authorization:(NSString *)authorization
                  clientVersion:(NSString *)clientVersion
                  body:(NSString *)body
                  maxBytes:(nonnull NSNumber *)maxBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(startNoteQuery:(NSString *)requestId
                  convexOrigin:(NSString *)convexOrigin
                  authorization:(NSString *)authorization
                  clientVersion:(NSString *)clientVersion
                  body:(NSString *)body
                  maxBytes:(nonnull NSNumber *)maxBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
