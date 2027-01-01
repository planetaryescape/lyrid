#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridOfflineReaderStore, NSObject)

RCT_EXTERN_METHOD(readOfflineReader:(NSString *)sessionHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(readOfflineReaderState:(NSString *)sessionHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(writeOfflineReader:(NSString *)sessionHandle
                  snapshot:(NSDictionary *)snapshot
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearOfflineReader:(NSString *)sessionHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(invalidateOfflineReader:(NSString *)sessionHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
