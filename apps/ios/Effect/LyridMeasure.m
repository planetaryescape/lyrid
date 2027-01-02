#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>
#import <UIKit/UIKit.h>
#import "LyridEffect-Swift.h"

@interface LyridMeasure : NSObject <RCTBridgeModule>
@end

@implementation LyridMeasure

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(buttonSize:(NSDictionary *)request)
{
  __block CGSize size = CGSizeZero;
  RCTUnsafeExecuteOnMainQueueSync(^{
    size = [LyridMeasureSwift buttonSizeWithRequest:request];
  });
  return @{@"width": @(size.width), @"height": @(size.height)};
}

@end
