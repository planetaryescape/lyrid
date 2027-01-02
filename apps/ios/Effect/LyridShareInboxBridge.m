#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LyridShareInbox, NSObject)

RCT_EXTERN_METHOD(getAccount:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(setAccount:(NSDictionary *)snapshot
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearAccount:(NSString *)serverOrigin
                  authUserId:(NSString *)authUserId
                  readerId:(NSString *)readerId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(drain:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
