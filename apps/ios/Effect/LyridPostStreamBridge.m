#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_REMAP_MODULE(LyridPostStream, LyridPostStream, RCTEventEmitter)

RCT_EXTERN_METHOD(startRequest:(NSString *)requestId
                  url:(NSString *)url
                  headers:(NSDictionary *)headers
                  body:(NSString *)body
                  maxBytes:(nonnull NSNumber *)maxBytes)

RCT_EXTERN_METHOD(cancelRequest:(NSString *)requestId)

@end
