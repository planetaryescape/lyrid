#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>

static UIColor *lyridColor(NSString *name)
{
  NSDictionary<NSString *, NSString *> *pages = @{
    @"paper": @"#faf8f5",
    @"sepia": @"#f3ead8",
    @"snow": @"#ffffff",
    @"dusk": @"#34302c",
    @"night": @"#201d1b",
    @"ink": @"#0e1014"
  };
  NSString *hex = pages[name];
  if (hex == nil) return UIColor.systemBackgroundColor;
  NSString *digits = [hex stringByReplacingOccurrencesOfString:@"#" withString:@""];
  unsigned int value = 0;
  [[NSScanner scannerWithString:digits] scanHexInt:&value];
  return [UIColor colorWithRed:((value >> 16) & 0xFF) / 255.0
                         green:((value >> 8) & 0xFF) / 255.0
                          blue:(value & 0xFF) / 255.0
                         alpha:1];
}

static UIUserInterfaceStyle lyridStyle(NSString *name)
{
  if ([name isEqualToString:@"auto"]) return UIUserInterfaceStyleUnspecified;
  if ([name isEqualToString:@"dusk"] || [name isEqualToString:@"night"] ||
      [name isEqualToString:@"ink"]) return UIUserInterfaceStyleDark;
  return UIUserInterfaceStyleLight;
}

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
  dispatch_async(dispatch_get_main_queue(), ^{
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
      if (![scene isKindOfClass:UIWindowScene.class]) continue;
      for (UIWindow *window in ((UIWindowScene *)scene).windows) {
        window.overrideUserInterfaceStyle = lyridStyle(name);
        window.backgroundColor = lyridColor(name);
      }
    }
  });
}

@end
