#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridSelectedServerStore, NSObject)

RCT_EXTERN_METHOD(readSelectedServer:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(writeSelectedServer:(NSString *)serverOrigin
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearSelectedServer:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
