#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridEnglishDictionary, NSObject)

RCT_EXTERN_METHOD(meanings:(nullable id)request
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
