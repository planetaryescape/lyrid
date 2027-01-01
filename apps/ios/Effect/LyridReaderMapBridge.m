#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridReaderMap, NSObject)

RCT_EXTERN_METHOD(matchParagraphs:(NSDictionary *)request
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
