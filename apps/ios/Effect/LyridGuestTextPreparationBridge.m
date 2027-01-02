#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridGuestTextPreparation, NSObject)

RCT_EXTERN_METHOD(prepareText:(NSString *)title
                  text:(NSString *)text
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
