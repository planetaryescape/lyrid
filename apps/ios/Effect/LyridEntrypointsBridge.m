#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_REMAP_MODULE(LyridEntrypoints, LyridEntrypoints, RCTEventEmitter)

RCT_EXTERN_METHOD(initial:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
