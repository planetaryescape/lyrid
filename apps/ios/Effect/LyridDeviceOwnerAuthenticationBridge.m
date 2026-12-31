#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridDeviceOwnerAuthentication, NSObject)

RCT_EXTERN_METHOD(evaluatePolicy:(NSString *)requestId
                  policy:(NSString *)policy
                  localizedReason:(NSString *)localizedReason
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(cancelRequest:(NSString *)requestId)

@end
