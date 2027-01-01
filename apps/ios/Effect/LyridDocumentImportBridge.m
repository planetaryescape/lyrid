#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridDocumentImport, NSObject)

RCT_EXTERN_METHOD(pick:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(upload:(NSString *)token
                  address:(NSString *)address
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(discard:(NSString *)token
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
