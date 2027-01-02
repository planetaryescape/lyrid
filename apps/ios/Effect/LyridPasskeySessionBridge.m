#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridPasskeySession, NSObject)

RCT_EXTERN_METHOD(authenticate:(NSString *)requestId
                  serverOrigin:(NSString *)serverOrigin
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(cancelRequest:(NSString *)requestId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
