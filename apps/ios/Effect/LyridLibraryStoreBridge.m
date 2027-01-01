#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridLibraryStore, NSObject)

RCT_EXTERN_METHOD(readLibrary:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(commitLibrary:(NSDictionary *)request
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
