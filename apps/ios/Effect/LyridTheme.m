#import <React/RCTBridgeModule.h>

@interface LyridTheme : NSObject <RCTBridgeModule>
@end

@implementation LyridTheme

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(current)
{
  return [NSUserDefaults.standardUserDefaults stringForKey:@"deskTheme"] ?: @"auto";
}

RCT_EXPORT_METHOD(save:(NSString *)name)
{
  [NSUserDefaults.standardUserDefaults setObject:name forKey:@"deskTheme"];
}

@end
