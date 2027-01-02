#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridNarrator, NSObject)

RCT_EXTERN_METHOD(send:(NSDictionary *)request
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(watch:(nonnull NSNumber *)revision
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(voices:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
