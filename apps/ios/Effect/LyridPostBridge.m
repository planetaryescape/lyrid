#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridPost, NSObject)

RCT_EXTERN_METHOD(send:(NSString *)requestId
                  url:(NSString *)url
                  headers:(NSDictionary *)headers
                  body:(NSString *)body
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(cancel:(NSString *)requestId)

@end
